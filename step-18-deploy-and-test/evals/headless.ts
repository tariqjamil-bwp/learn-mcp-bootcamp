// Signing in WITHOUT a browser, for scripts that run in CI: account -> authorize -> consent -> code -> token.
// It is the same road Claude takes (OAuth with PKCE), done with plain fetch calls. Used by:
//   evals/ci-token.ts          a read-only token for the evals that gate a release
//   tests/live/isolation.ts    two test people on staging, to prove one company cannot see the other
// Python picture: `requests.Session()` that keeps the cookie, then follows the redirects by hand so we can read the code.
import { createHash, randomBytes } from "node:crypto";

export type Person = { email: string; cookie: string };

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

// Better Auth refuses a POST whose Origin is not the server's own address, so we send it.
async function post(server: string, path: string, body: unknown, cookie = ""): Promise<Response> {
  return fetch(`${server}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: server, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
    redirect: "manual",
  });
}

export async function signUp(server: string, name: string, email: string, password: string): Promise<Person> {
  const res = await post(server, "/api/auth/sign-up/email", { name, email, password });
  if (res.status !== 200) throw new Error(`sign-up answered ${res.status}`);
  return { email, cookie: cookiesOf(res) };
}

export async function signIn(server: string, email: string, password: string): Promise<Person> {
  const res = await post(server, "/api/auth/sign-in/email", { email, password });
  if (res.status !== 200) throw new Error(`sign-in answered ${res.status}`);
  return { email, cookie: cookiesOf(res) };
}

// Asks for a token as `clientId`. The redirect address is only READ, never opened: nothing listens there.
export async function getToken(server: string, person: Person, clientId: string, redirect: string, scope: string): Promise<string> {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, scope, state: randomBytes(8).toString("base64url"), code_challenge: challenge, code_challenge_method: "S256", resource: `${server}/mcp` });
  let res = await fetch(`${server}/api/auth/oauth2/authorize?${query}`, { headers: { cookie: person.cookie }, redirect: "manual" });
  // This Better Auth answers a fetch with JSON {redirect, url} instead of a 302, so read either form.
  const where = res.headers.get("location") ?? ((await res.json()) as { url?: string }).url ?? "about:blank";
  let next = new URL(where, server);
  if (next.pathname === "/consent") {
    // The person presses Allow: the page sends the signed query back unchanged.
    res = await post(server, "/api/auth/oauth2/consent", { accept: true, oauth_query: next.search.slice(1) }, person.cookie);
    next = new URL(((await res.json()) as { url?: string }).url ?? "about:blank");
  }
  const code = next.searchParams.get("code");
  if (!code) throw new Error(`no code: ${next.searchParams.get("error") ?? `status ${res.status}`}`);
  const answer = await fetch(`${server}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource: `${server}/mcp` }),
  });
  const body = (await answer.json()) as { access_token?: string; error?: string };
  if (!body.access_token) throw new Error(`no token: ${body.error ?? answer.status}`);
  return body.access_token;
}

export type ToolResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };

// One MCP call over HTTP, the way tests/integration/sign-in.ts does it.
export async function rpc(server: string, token: string, method: string, params: Record<string, unknown> = {}): Promise<{ status: number; result?: any; error?: { message: string } }> {
  const name = typeof params.name === "string" ? params.name : undefined;
  const res = await fetch(`${server}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(name ? { "mcp-name": name } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "live-check", version: "1.0.0" } }, ...params } }),
  });
  const text = await res.text();
  try { return { status: res.status, ...JSON.parse(text) }; } catch { return { status: res.status }; }
}
export async function callTool(server: string, token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const answer = await rpc(server, token, "tools/call", { name, arguments: args });
  if (!answer.result) throw new Error(`${name}: HTTP ${answer.status} ${answer.error?.message ?? ""}`);
  return answer.result as ToolResult;
}
