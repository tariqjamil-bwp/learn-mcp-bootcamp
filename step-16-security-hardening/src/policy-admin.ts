// What add_policy_document does. mcp.ts checks the caller is an admin BEFORE calling this, so
// nothing below runs (no validation, no embedding, no database connection) for a member.
//
// Order: validate -> embed (no connection open) -> ONE tenant transaction that replaces the document.
// The company and the user come from `ctx` (the verified token), never from the input.
import { forTenant } from "./db";
import { embed } from "./embed";
import { EmbeddingError } from "./policy-search";
import { UPLOAD_LIMITS, splitRules, titleToSlug } from "./policy-text";
import { replaceDocument } from "./policy-write";
import type { TenantContext } from "./tenant";

export type AddPolicyResult =
  | { ok: true; message: string; documentId: string; title: string; version: number; created: boolean; rules: number }
  | { ok: false; problem: string };

export async function addPolicyDocument(ctx: TenantContext, input: { title: string; text: string }): Promise<AddPolicyResult> {
  const title = input.title.trim().replace(/\s+/g, " ");
  if (title.length < 3 || title.length > 100) return { ok: false, problem: "The title must be 3 to 100 characters. Give the document a shorter or longer title and try again." };

  // The id is made from the title. It is never typed by the caller, and never a company id.
  const documentId = titleToSlug(title);
  if (!documentId) {
    return { ok: false, problem: "The title needs at least one letter (a to z) or digit, because the document's id is made from it. Add an English word or a number to the title, for example 'Returns policy', and try again." };
  }

  if (input.text.length > UPLOAD_LIMITS.maxChars) {
    return { ok: false, problem: `The document is ${input.text.length} characters; the limit is ${UPLOAD_LIMITS.maxChars}. Shorten it or split it into two documents.` };
  }
  let rules;
  try {
    rules = splitRules(input.text, UPLOAD_LIMITS).passages;
  } catch (error) {
    // splitRules messages are written for the caller ("Rule 3 is longer than ...").
    return { ok: false, problem: `${(error as Error).message} Write one rule per line, numbered "1. text", "2. text", with no gaps, and send it again.` };
  }

  // Embed BEFORE opening a connection: a slow or failing model must not hold a transaction open.
  // (embed() throws a plain error if Workers AI fails; the tool turns that into a safe message.)
  let vectors: number[][];
  try {
    vectors = await embed(rules.map((r) => r.content));
  } catch (error) {
    console.error("embedding failed", { name: (error as Error).name });
    throw new EmbeddingError("embedding failed");
  }

  const doc = { id: documentId, title, passages: rules.map((r, i) => ({ line: r.line, content: r.content, vector: vectors[i]! })) };
  // One transaction: the old version and its passages are replaced together, or not at all.
  const result = await forTenant(ctx, (q) => replaceDocument(q, ctx.orgId, doc, ctx.userId, true));

  if (!result.ok) {
    return {
      ok: false,
      problem: `A different document, "${result.existingTitle}", already uses the id "${documentId}". To replace that one, use exactly its title. To add a new one, choose a title that is not similar to it.`,
    };
  }
  const message = result.created
    ? `Created "${title}" (id ${documentId}), version ${result.version}, ${result.rules} rule(s). It can be found by search_sales_policy now.`
    : `Replaced "${title}" (id ${documentId}). It is now version ${result.version} with ${result.rules} rule(s); the previous version is gone.`;
  return { ok: true, message, documentId, title, version: result.version, created: result.created, rules: result.rules };
}
