// Better Auth setup. `createAuth(env)` runs per request, because the D1 binding
// (env.DB) only exists once a request is being handled.
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";
import { companyForToken, mustChooseCompany, pickedCompany } from "./company-choice";
import { hashPassword, verifyPassword } from "./password";
import { ALL_SCOPES } from "./guard";
import { ORG_CLAIM } from "./tenant";

// Client ID Metadata Documents (CIMD): a client's client_id is an HTTPS URL, and we
// download its metadata from there. That makes us fetch URLs chosen by strangers, so
// this wrapper refuses anything that could reach our own network.
// Workers fetch only reaches the public internet (DNS and connection are handled by
// Cloudflare), so we add the checks we can do ourselves: https only, a real host name
// (no IP address, no localhost), no redirects, a short timeout and a small size limit.
const MAX_METADATA_BYTES = 64 * 1024;

export async function safeFetchClientMetadata(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const host = url.hostname;
  const isIpOrLocal =
    /^[\d.]+$/.test(host) || host.includes(":") || host === "localhost" || /\.(localhost|local|internal)$/.test(host);
  if (url.protocol !== "https:" || isIpOrLocal) throw new Error("Client metadata URL must be a public https host name.");

  const res = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(5000) });
  if (res.status >= 300 && res.status < 400) throw new Error("Client metadata URL must not redirect.");

  // Read the body in pieces and stop as soon as it is too big, so a huge response
  // from a stranger's server can never fill our memory.
  if (Number(res.headers.get("content-length") ?? 0) > MAX_METADATA_BYTES) throw new Error("Client metadata document is too large.");
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_METADATA_BYTES) {
      await reader.cancel();
      throw new Error("Client metadata document is too large.");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  // Only pass on the content type: the original headers may describe a compressed body.
  return new Response(body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
}

export function createAuth(env: Env) {
  // Better Auth talks to D1 through Kysely, a small SQL builder.
  const db = new Kysely({ dialect: new D1Dialect({ database: env.DB }) });

  // The hook below needs `auth.api`, which does not exist until betterAuth() returns.
  // This variable is filled in right after, and only used later, when a session is created.
  let api: { createOrganization(args: { body: Record<string, unknown> }): Promise<unknown> };

  const auth = betterAuth({
    database: { db, type: "sqlite" },
    baseURL: env.BASE_URL,
    secret: env.BETTER_AUTH_SECRET,
    // Email and password, so you can sign in while testing.
    // Native Web Crypto hashing (src/password.ts): Better Auth's default scrypt exceeded the Worker CPU limit.
    emailAndPassword: { enabled: true, password: { hash: hashPassword, verify: verifyPassword } },
    // Slow down password guessing. Better Auth only rate-limits in production mode by
    // default, which Workers do not report, so it is switched on explicitly. It needs the
    // caller's IP: Cloudflare puts it in cf-connecting-ip. Limits are counted in memory
    // per Worker instance, so this is a speed bump, not a hard wall (see NOTES.md).
    rateLimit: { enabled: true },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    plugins: [
      // A "company" is a Better Auth organization. The person who creates it gets the
      // role "admin" (the bootcamp uses only member and admin).
      organization({ creatorRole: "admin" }),
      jwt({ disableSettingJwtHeader: true }),
      // consentPage is required by the plugin: the screen where a user approves a client (built later).
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${env.BASE_URL}/mcp`,
        // Step 16: the permissions a client can ask for. Each tool needs one of the three (src/guard.ts); the
        // person's ROLE is still checked separately, so approving a scope never makes a member an admin.
        scopes: ["openid", "profile", "email", "offline_access", ...ALL_SCOPES],
        // Put the user's company in the access token when they connect. A person in several
        // companies picks one on /select-company (postLogin below); the pick is remembered with
        // the consent (referenceId) and is used only if they are still a member. Anyone else gets
        // their only company. The role is deliberately NOT in the token: it is re-read from D1
        // on every request (tenant.ts).
        postLogin: {
          page: "/select-company",
          shouldRedirect: ({ user, isContinuation }) => mustChooseCompany(env.DB, user.id, isContinuation),
          consentReferenceId: ({ session }) => pickedCompany(session),
        },
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user) return {};
          const orgId = await companyForToken(env.DB, user.id, referenceId);
          return orgId ? { [ORG_CLAIM]: orgId } : {};
        },
      }),
      cimd({ fetchClientMetadataResource: safeFetchClientMetadata, metadataProfile: "mcp-2026-07-28" }),
    ],
    databaseHooks: {
      session: {
        create: {
          // Runs for every new session, including the one created at sign-up.
          // 1. A user with no company yet gets a personal one (and is its admin). Doing it
          //    here, not in a "user created" hook, guarantees the company exists before
          //    the first session and before any token is issued.
          // 2. The session then points at the user's company. The company comes from the
          //    member table, never from anything the user types.
          before: async (session) => {
            const findOrg = () =>
              env.DB.prepare('SELECT "organizationId" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" LIMIT 1')
                .bind(session.userId)
                .first<{ organizationId: string }>();
            let row = await findOrg();
            if (!row) {
              const user = await env.DB.prepare('SELECT "name" FROM "user" WHERE "id" = ?')
                .bind(session.userId)
                .first<{ name: string }>();
              await api.createOrganization({
                body: {
                  name: `${user?.name ?? "My"}'s company`,
                  slug: `company-${session.userId.toLowerCase()}`,
                  userId: session.userId,
                  keepCurrentActiveOrganization: true,
                },
              });
              row = await findOrg();
            }
            return { data: { ...session, activeOrganizationId: row?.organizationId } };
          },
        },
      },
    },
  });
  api = auth.api;
  return auth;
}
