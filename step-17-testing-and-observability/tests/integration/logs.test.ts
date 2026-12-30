// What ends up in the logs, checked on real requests: every tools/call leaves exactly one line, the line says what
// kind of problem it was, and no customer data or token is in it.
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ fail: false }));
vi.mock("../../src/db", () => ({
  forTenant: async (_ctx: unknown, fn: (q: () => Promise<unknown[]>) => Promise<unknown>) => {
    // A real Postgres error quotes the row it choked on. That text must never reach a log.
    if (db.fail) throw Object.assign(new Error("duplicate key: (email)=(secret.customer@example.com)"), { code: "23505" });
    return fn(async () => []);
  },
}));
import { FULL_CLIENT, READ_ONLY_CLIENT, callTool, connect, prepareDatabase, rpc, signUp } from "./sign-in";

let token = "", readOnly = "", userId = "";
let lines: string[] = [];
const toolLines = () => lines.filter((l) => l.startsWith('{"event":"tool_call"')).map((l) => JSON.parse(l) as Record<string, unknown>);

beforeAll(async () => {
  (env as { SCOPES_ENFORCED: string }).SCOPES_ENFORCED = "true";
  await prepareDatabase();
  const person = await signUp("Lina");
  userId = person.userId;
  token = (await connect(person, FULL_CLIENT, "openid sales:read sales:write company:admin")).token!;
  readOnly = (await connect(person, READ_ONLY_CLIENT, "openid sales:read")).token!;
}, 60_000);
beforeEach(() => {
  lines = [];
  db.fail = false;
  for (const m of ["log", "error", "warn"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("one log line per tool call", () => {
  it("a good call: tool, user, company, role, result, duration, argument names", async () => {
    await callTool(token, "list_orders", { customer: "Very Private Customer" });
    expect(toolLines()).toHaveLength(1);
    expect(toolLines()[0]).toMatchObject({ tool: "list_orders", user: userId, role: "admin", result: "ok", args: expect.arrayContaining(["customer"]) });
    expect(toolLines()[0]!.duration_ms).toEqual(expect.any(Number));
    expect(toolLines()[0]).not.toHaveProperty("error_type");
  });

  it("says WHY a call failed", async () => {
    await callTool(readOnly, "create_order", { customer_email: "a@example.com", items: [{ product: "Rice", quantity: 1 }] });
    expect(toolLines().at(-1)).toMatchObject({ tool: "create_order", result: "denied", error_type: "missing_scope" });
    await callTool(token, "submit_draft");
    expect(toolLines().at(-1)).toMatchObject({ tool: "submit_draft", result: "error", error_type: "refused" });
    db.fail = true;
    await callTool(token, "list_orders");
    expect(toolLines().at(-1)).toMatchObject({ tool: "list_orders", result: "error", error_type: "database" });
    expect(toolLines()).toHaveLength(3);
  });

  it("also logs calls that never reached a tool, without copying what the client typed", async () => {
    await rpc(token, "tools/call", { name: "drop_all_tables", arguments: {} });
    await rpc(token, "tools/call", { name: "answer_business_question", arguments: { question: "made-up-question" } });
    expect(toolLines()).toMatchObject([
      { tool: "unknown_tool", result: "error", error_type: "invalid_request" },
      { tool: "answer_business_question", result: "error", error_type: "invalid_request" },
    ]);
    expect(lines.join("\n")).not.toContain("drop_all_tables");
    expect(lines.join("\n")).not.toContain("made-up-question");
  });

  it("never logs argument values, emails, database error text or the token", async () => {
    await callTool(token, "add_to_draft", { product: "Private Product", quantity: 1, customer_email: "private.buyer@example.com" });
    db.fail = true;
    await callTool(token, "list_orders", { customer: "Very Private Customer" });
    const all = lines.join("\n");
    for (const secret of ["Private Product", "private.buyer@example.com", "Very Private Customer", "secret.customer@example.com", "lina@example.com", token, token.slice(-40)]) expect(all).not.toContain(secret);
  });

  it("other requests (tools/list) are not logged as tool calls", async () => {
    await rpc(token, "tools/list");
    expect(toolLines()).toEqual([]);
  });
});
