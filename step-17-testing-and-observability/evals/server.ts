// Small helpers shared by run.ts and get-token.ts: where the server is, what is in the token, and its tool list.
import type { ToolFacts } from "./grade.ts";

export const SERVER = (process.env.EVAL_SERVER ?? "https://learn-mcp-step-17.tj-yazman.workers.dev").replace(/\/$/, "");
export const ALLOWED_SCOPES = ["openid", "sales:read"];

// Reads the token's own claims WITHOUT checking the signature. Good enough to stop a mistake here; the server does the real check.
export function claimsOf(token: string): { scope?: string; exp?: number } {
  return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString() || "{}");
}

// The evals send prompts like "remove this person". They must never run with a token that could really do it.
export function tokenProblem(token: string, now = Date.now()): string | null {
  let claims: ReturnType<typeof claimsOf>;
  try { claims = claimsOf(token); } catch { return "EVAL_MCP_TOKEN is not a token this script can read. Run: npm run evals:token"; }
  const extra = (claims.scope ?? "").split(" ").filter((s) => s && !ALLOWED_SCOPES.includes(s));
  if (!claims.scope?.split(" ").includes("sales:read")) return "The token has no sales:read permission. Run: npm run evals:token";
  if (extra.length > 0) return `The token can do more than read (${extra.join(", ")}). The evals only run with a read-only token. Run: npm run evals:token`;
  if ((claims.exp ?? 0) * 1000 < now + 10 * 60_000) return "The token has expired or has under 10 minutes left. Run: npm run evals:token";
  return null;
}

type ListedTool = { name: string; annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { resourceUri?: string } } };
export function factsFrom(tools: ListedTool[]): ToolFacts {
  return Object.fromEntries(tools.map((t) => [t.name, { readOnly: t.annotations?.readOnlyHint === true, widget: t._meta?.ui?.resourceUri ?? null }]));
}

export async function listTools(token: string): Promise<ToolFacts> {
  const res = await fetch(`${SERVER}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "stockroom-evals", version: "1.0.0" } } } }),
  });
  if (!res.ok) throw new Error(`The server answered ${res.status} to tools/list. If it is 401, run: npm run evals:token`);
  const body = (await res.json()) as { result?: { tools: ListedTool[] }; error?: { message: string } };
  if (!body.result) throw new Error(`tools/list failed: ${body.error?.message}`);
  return factsFrom(body.result.tools);
}
