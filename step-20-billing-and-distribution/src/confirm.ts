// Step 16: confirm destructive or irreversible tools before they run.
//
// Why: a tool call can come from a model that was steered by text in the data (prompt injection), so the
// server will not remove a person, clear a draft, replace a policy or publish a report on one call alone.
// Two ways to confirm, same protection:
//   1. Elicitation (the client supports it): the first call answers `input_required` with a small form that
//      says exactly what will happen and asks the person to TYPE a word (the email, the title...). The client
//      retries the same call with the typed word and our sealed `requestState`.
//   2. Two calls (the client has no elicitation, which is true of Claude and ChatGPT today): the first call
//      returns a summary and a sealed `confirmationToken`; the second must send that token back plus the word.
//
// The sealed state is HMAC-signed (SDK's createRequestStateCodec, key = the CONFIRM_SECRET Wrangler secret)
// and bound to company + user, and its payload names the tool and a hash of the arguments. So a state that is
// changed, expired, from another user or company, or for other arguments is refused.
// Python picture: itsdangerous / hmac.compare_digest over a JSON payload with an expiry.
import { CLIENT_CAPABILITIES_META_KEY, acceptedContent, createRequestStateCodec, inputRequired } from "@modelcontextprotocol/server";
import type { RequestStateCodec, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { currentTenant } from "./tenant";

export const CONFIRM_TTL_SECONDS = 300;
export const MIN_SECRET_BYTES = 32;

// "e" = state for an elicitation round, "k" = the token of the two-call fallback, "u" = the upgrade link was shown (step 20). Not interchangeable.
export type ConfirmState = { k: "e" | "k" | "u"; t: string; a: string };
export type ConfirmCodec = RequestStateCodec<ConfirmState>;

// Fields every confirmable tool adds to its input (all optional: the first call sends neither).
export const confirmationFields = {
  confirmationToken: z.string().max(2000).optional().describe("From the first call's answer. Send it back, with confirmationText, only after the user has typed the confirmation word."),
  confirmationText: z.string().max(300).optional().describe("The exact word the USER typed to confirm, as the first answer asked."),
};

// Returns null when the secret is missing or too short: confirmable tools then refuse (fail closed)
// and the rest of the server keeps working.
export function makeConfirmCodec(secret: string | undefined): ConfirmCodec | null {
  if (!secret || new TextEncoder().encode(secret).length < MIN_SECRET_BYTES) return null;
  return createRequestStateCodec<ConfirmState>({
    key: secret,
    ttlSeconds: CONFIRM_TTL_SECONDS,
    // Bound to the company and the person from the verified sign-in, never to anything in the request.
    bind: () => {
      const t = currentTenant();
      return `${t.orgId}\0${t.userId}`;
    },
  });
}

// Same arguments => same hash. Keys sorted, confirmation fields left out, so the retry matches the first call.
export async function hashArgs(args: Record<string, unknown>): Promise<string> {
  const clean = Object.fromEntries(Object.entries(args).filter(([k]) => k !== "confirmationToken" && k !== "confirmationText").sort(([a], [b]) => (a < b ? -1 : 1)));
  const bytes = new TextEncoder().encode(JSON.stringify(clean));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type ConfirmSpec = {
  tool: string;
  args: Record<string, unknown>;
  // The word the person must type, and what will happen, in words the person can check.
  phrase: string;
  summary: string;
};

const refuse = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
const typedSchema = z.object({ typed: z.string().max(300) });
const typedOk = (typed: unknown, phrase: string) => typeof typed === "string" && typed.trim() === phrase;

// ok = go ahead. Otherwise `result` is what the tool must return as is (a question, or a refusal).
export async function confirmAction(
  sctx: ServerContext,
  codec: ConfirmCodec | null,
  spec: ConfirmSpec,
  supplied: { confirmationToken?: string; confirmationText?: string },
): Promise<{ ok: true } | { ok: false; result: unknown }> {
  if (!codec) return { ok: false, result: refuse("This action needs a confirmation, and confirmations are not set up on this server, so nothing was changed. Ask an administrator of the server to set CONFIRM_SECRET.") };
  const argsHash = await hashArgs(spec.args);

  // Round 2 of an elicitation: the SDK already verified the sealed state (signature, expiry, company and user).
  const state = sctx.mcpReq.requestState<ConfirmState>();
  if (state !== undefined) {
    if (state.k !== "e" || state.t !== spec.tool || state.a !== argsHash) {
      return { ok: false, result: refuse("That confirmation was for a different request, so nothing was changed. Start again.") };
    }
    const answer = acceptedContent(sctx.mcpReq.inputResponses, "confirm");
    if (!answer) return { ok: false, result: refuse("The confirmation was declined or cancelled. Nothing was changed.") };
    const parsed = typedSchema.safeParse(answer);
    if (parsed.success && typedOk(parsed.data.typed, spec.phrase)) return { ok: true };
    return { ok: false, result: refuse(`The confirmation word did not match, so nothing was changed. It must be exactly: ${spec.phrase}`) };
  }

  // Round 2 of the two-call fallback.
  if (supplied.confirmationToken !== undefined) {
    let payload: ConfirmState;
    try {
      payload = await codec.verify(supplied.confirmationToken, sctx);
    } catch {
      return { ok: false, result: refuse("The confirmation token is not valid or has expired (it lasts 5 minutes, for you only). Nothing was changed. Call again without it to get a new one.") };
    }
    if (payload.k !== "k" || payload.t !== spec.tool || payload.a !== argsHash) {
      return { ok: false, result: refuse("That confirmation token was for a different request. Nothing was changed. Call again without it to get a new one.") };
    }
    if (!typedOk(supplied.confirmationText, spec.phrase)) {
      return { ok: false, result: refuse(`The confirmation word did not match, so nothing was changed. The user must type exactly: ${spec.phrase}`) };
    }
    return { ok: true };
  }

  // First call: ask.
  // The client says what it can do in every request (2026-07-28 has no initialize handshake).
  const caps = (sctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: unknown } | undefined;
  if (caps?.elicitation !== undefined) {
    const requestState = await codec.mint({ k: "e", t: spec.tool, a: argsHash }, sctx);
    return {
      ok: false,
      result: inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message: `${spec.summary}\nTo confirm, type exactly: ${spec.phrase}`,
            requestedSchema: z.object({ typed: z.string().max(300).describe(`Type ${spec.phrase} to confirm`) }),
          }),
        },
        requestState,
      }),
    };
  }
  const token = await codec.mint({ k: "k", t: spec.tool, a: argsHash }, sctx);
  const text =
    `CONFIRMATION NEEDED. Nothing has been changed yet.\n${spec.summary}\n` +
    `Show this to the user and ask them to type exactly: ${spec.phrase}\n` +
    `Only after they have typed it, call ${spec.tool} again with the SAME arguments plus confirmationToken and confirmationText (what they typed). ` +
    `The token is valid for 5 minutes, for this user only. Never type the confirmation word for the user.\n` +
    `confirmationToken: ${token}`;
  return { ok: false, result: { content: [{ type: "text" as const, text }], structuredContent: { needsConfirmation: true, confirmationWord: spec.phrase, confirmationToken: token } } };
}
