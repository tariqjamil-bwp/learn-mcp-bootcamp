// Step 05: sign-in (from step 04). Every request lands here first.
// - /api/auth/*       Better Auth (sign up, sign in, OAuth endpoints)
// - /.well-known/*    discovery documents so Claude / ChatGPT can find the OAuth endpoints
// - /mcp              the MCP server, but only with a valid access token
import { requireMcpAuth } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { createAuth } from "./auth";
import { handler as mcpHandler } from "./mcp";
import { resolveTenant, runAs } from "./tenant";
import { consentPage, selectCompanyPage, signInPage } from "./pages";

export default {
  async fetch(request, env, ctx) {
    const auth = createAuth(env);
    const { pathname } = new URL(request.url);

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

    // The pages Better Auth sends the browser to during the OAuth connect flow.
    if (request.method === "GET" && pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && pathname === "/consent") return consentPage();
    if (request.method === "GET" && pathname === "/select-company") return selectCompanyPage();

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
          return runAs(who.ctx, () => mcpHandler(req, env, ctx));
        },
        { resource: `${env.BASE_URL}/mcp` },
      )(request);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
