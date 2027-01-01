// Sign-in (from step 04) in front of the MCP server. Every request lands here first.
// - /sign-in, /consent, /select-company   static pages, answered without building auth
// - /api/auth/*       Better Auth (sign up, sign in, OAuth endpoints)
// - /.well-known/*    discovery documents so Claude / ChatGPT can find the OAuth endpoints
// - /mcp              the MCP server, but only with a valid access token
import { requireMcpAuth } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { createAuth } from "./auth";
import { handleEventsQueue, isEventsQueue } from "./events";
import { handleQueue } from "./imports";
import { ALL_SCOPES } from "./guard";
import { handler as mcpHandler } from "./mcp";
import { resolveTenant, runAs } from "./tenant";
import { consentPage, selectCompanyPage, signInPage } from "./pages";
import { billingCancelledPage, billingSuccessPage, plansPage } from "./billing-pages";
import { handleStripeWebhook } from "./billing-store";
import { billingEnforced, planFor } from "./billing";

// Cloudflare finds the Durable Object class through the Worker's main file, so it is exported here.
export { UserState } from "./user-state";
// Step 13: the same goes for the Workflow class that builds year-end reports.
export { SalesReportWorkflow } from "./report-workflow";

// Which environment is this, and which version of the code? Both are labels, never data.
// ENVIRONMENT is a plain variable in wrangler.jsonc. The version id comes from Cloudflare (version_metadata binding).
export function healthz(env: Env): Response {
  const body = { ok: true, server: "learn-mcp-step-20", environment: env.ENVIRONMENT, version: env.CF_VERSION_METADATA?.id ?? "local" };
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // The three static pages need no auth object, so they are answered BEFORE createAuth runs
    // (building it costs CPU, and the Free plan allows only 10 ms per request).
    if (request.method === "GET" && pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && pathname === "/consent") return consentPage();
    if (request.method === "GET" && pathname === "/select-company") return selectCompanyPage();

    // Step 20: pages that open outside the chat (static, no company data), and Stripe's webhook. The webhook has no sign-in:
    // its signature is the credential (src/billing-store.ts). All of these are answered BEFORE createAuth runs.
    if (request.method === "GET" && pathname === "/plans") return plansPage();
    if (request.method === "GET" && pathname === "/billing/success") return billingSuccessPage();
    if (request.method === "GET" && pathname === "/billing/cancelled") return billingCancelledPage();
    if (pathname === "/stripe/webhook") return handleStripeWebhook(request, { db: env.DB, secret: env.STRIPE_WEBHOOK_SECRET });

    // Step 18: a health check for the release pipeline. No sign-in, no database, no company data: only WHICH
    // environment answered and WHICH version of the code it is running. CI calls it after each deploy.
    if (request.method === "GET" && pathname === "/healthz") return healthz(env);

    // Unknown paths get their 404 without building auth either.
    const needsAuth =
      pathname.startsWith("/api/auth/") ||
      pathname.startsWith("/.well-known/oauth-authorization-server") ||
      pathname.startsWith("/.well-known/openid-configuration") ||
      pathname.startsWith("/.well-known/oauth-protected-resource") ||
      pathname === "/mcp";
    if (!needsAuth) return new Response("Not found", { status: 404 });

    // Built once per request and never kept between requests: its async set-up must not be shared.
    const auth = createAuth(env);

    if (pathname.startsWith("/api/auth/")) return auth.handler(request);

    // Discovery. The issuer is BASE_URL/api/auth, so its metadata is at the
    // path-suffixed well-known URL (RFC 8414), and the plain one is served too.
    if (pathname.startsWith("/.well-known/oauth-authorization-server")) {
      return oauthProviderAuthServerMetadata(auth)(request);
    }
    if (pathname.startsWith("/.well-known/openid-configuration")) {
      return oauthProviderOpenIdConfigMetadata(auth)(request);
    }
    if (pathname.startsWith("/.well-known/oauth-protected-resource")) return auth.handler(request);

    if (pathname === "/mcp") {
      // 1. No valid token: 401 with a WWW-Authenticate header pointing at the metadata.
      // 2. Valid token: work out the tenant context (company from the token, role and tier from D1).
      //    Not a member of that company: 403.
      // 3. Otherwise run the MCP server as that person.
      return requireMcpAuth(
        auth,
        async (req, claims) => {
          const who = await resolveTenant(env.DB, claims);
          if ("response" in who) return who.response;
          // Step 20: the company's plan, read from D1 on EVERY request, like the role. Never from the token, never remembered.
          const plan = billingEnforced() ? await planFor(env.DB, who.ctx.orgId) : undefined;
          return runAs(plan ? { ...who.ctx, plan } : who.ctx, () => mcpHandler(req, env, ctx));
        },
        // The token must be issued for THIS server (audience = resource), and the 401 asks clients to request the three scopes.
        { resource: `${env.BASE_URL}/mcp`, challengeScopes: [...ALL_SCOPES] },
      )(request);
    }

    // Unreachable: needsAuth only lets the paths above through.
    return new Response("Not found", { status: 404 });
  },

  // Step 12: Cloudflare calls this with a batch of queue messages (order-imports, and its dead-letter queue).
  // The same Worker that answers /mcp is the consumer. There is no user here, so imports.ts re-checks
  // the person named in each message's tenant envelope before it writes anything.
  // Step 15: the same handler also receives the event queue (order-events). One Worker, two jobs, told apart by queue name.
  async queue(batch) {
    // Step 18: staging and production have different queue names, so the kind is told by the name's shape.
    if (isEventsQueue(batch.queue)) await handleEventsQueue(batch);
    else await handleQueue(batch);
  },
} satisfies ExportedHandler<Env>;
