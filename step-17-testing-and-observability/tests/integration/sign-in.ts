// Signs a test user in the way Claude does: account -> authorize -> consent -> code -> token -> /mcp with a Bearer token.
// Nothing here is mocked. The Worker is called from the outside (exports.default.fetch), so routing, Better Auth, D1,
// the token check, the scopes and the tools all run for real, inside the Workers runtime.
import { env, exports } from "cloudflare:workers";
import evalClient from "../../evals/eval-client.sql?raw";
import authSchema from "../../migrations/0001_auth.sql?raw";
import tenantSchema from "../../migrations/0002_tenant.sql?raw";
import auditSchema from "../../migrations/0003_audit_log.sql?raw";

export const READ_ONLY_CLIENT = "stockroom-evals"; // the client of `npm run evals`: may only ask for sales:read
export const FULL_CLIENT = "test-full"; // like Claude: may ask for all three scopes
const REDIRECT = "http://127.0.0.1:8976/callback";

const withoutComments = (sql: string) => sql.split("\n").filter((l) => !l.trim().startsWith("--")).join(" ");

export async function prepareDatabase(): Promise<void> {
  await env.DB.exec(authSchema);
  await env.DB.exec(tenantSchema);
  await env.DB.exec(withoutComments(auditSchema));
  // The first request makes Better Auth register this server as a resource that tokens can be issued for.
  await exports.default.fetch(`${env.BASE_URL}/api/auth/get-session`);
  // The same SQL file that is run on the live database, with the test address put in.
  const sql = withoutComments(evalClient).replaceAll("https://learn-mcp-step-17.tj-yazman.workers.dev", env.BASE_URL);
  await env.DB.exec(sql);
  await env.DB.exec(sql.replaceAll("'stockroom-evals", `'${FULL_CLIENT}`).replace('"sales:read"]', '"sales:read","sales:write","company:admin"]'));
}

const post = (path: string, body: unknown, cookie = "") =>
  exports.default.fetch(`${env.BASE_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: env.BASE_URL, "cf-connecting-ip": "203.0.113.50", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
    redirect: "manual",
  });
const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export type Person = { email: string; cookie: string; userId: string };

// Signing up also creates the person's own company (src/auth.ts) and makes them its admin.
export async function signUp(name: string): Promise<Person> {
  const email = `${name.toLowerCase()}@example.com`;
  const res = await post("/api/auth/sign-up/email", { name, email, password: "a-long-test-password-1" });
  if (res.status !== 200) throw new Error(`sign-up: ${res.status} ${await res.text()}`);
  const { user } = (await res.json()) as { user: { id: string } };
  return { email, cookie: cookiesOf(res), userId: user.id };
}

export async function connect(person: Person, clientId: string, scope: string): Promise<{ token?: string; refused?: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, scope, state: "s1", code_challenge: challenge, code_challenge_method: "S256", resource: `${env.BASE_URL}/mcp` });
  let res = await exports.default.fetch(`${env.BASE_URL}/api/auth/oauth2/authorize?${query}`, { headers: { cookie: person.cookie }, redirect: "manual" });
  let next = new URL(res.headers.get("location") ?? "about:blank", env.BASE_URL);
  if (next.pathname === "/consent") {
    // The user presses Allow: the page sends the signed query back unchanged.
    res = await post("/api/auth/oauth2/consent", { accept: true, oauth_query: next.search.slice(1) }, person.cookie);
    next = new URL(((await res.json()) as { url?: string }).url ?? "about:blank");
  }
  const code = next.searchParams.get("code");
  if (!code) return { refused: next.searchParams.get("error") ?? `status ${res.status}` };
  const answer = await exports.default.fetch(`${env.BASE_URL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: `${env.BASE_URL}/mcp` }),
  });
  const body = (await answer.json()) as { access_token?: string; error?: string };
  return body.access_token ? { token: body.access_token } : { refused: body.error ?? `status ${answer.status}` };
}

export type ToolResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, any> };
export type RpcAnswer = { status: number; result?: any; error?: { code: number; message: string } };

let nextId = 1;
export async function rpc(token: string, method: string, params: Record<string, unknown> = {}): Promise<RpcAnswer> {
  const name = typeof params.name === "string" ? params.name : typeof params.uri === "string" ? params.uri : undefined;
  const res = await exports.default.fetch(`${env.BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      host: new URL(env.BASE_URL).host, // a real browser or client always sends this
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: nextId++, method,
      params: {
        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "integration", version: "1.0.0" } },
        ...params,
      },
    }),
  });
  return { status: res.status, ...((await res.json()) as object) };
}
export async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const answer = await rpc(token, "tools/call", { name, arguments: args });
  if (!answer.result) throw new Error(JSON.stringify(answer));
  return answer.result as ToolResult;
}
