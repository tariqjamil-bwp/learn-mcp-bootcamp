// Step 11: the UserState Durable Object, the draft order tools and the write-call limit.
// Runs inside workerd with REAL Durable Objects. Only the Neon database is replaced by a fake query.
import { autoConfirm } from "./confirm-helper";
import { env } from "cloudflare:workers";
import { listDurableObjectIds, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type TenantContext, runAs } from "../src/tenant";
import { userObjectName } from "../src/tenant-names";
import { handler } from "../src/mcp";
import { CREATE_ORDER_SQL } from "../src/sales-sql";
import { DRAFT_TTL_MS, RATE_LIMIT, type UserState } from "../src/user-state";

vi.mock("../src/db", () => ({ forTenant: vi.fn() }));
import { type Query, forTenant } from "../src/db";
const fakeQuery = vi.fn<Query>();

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};
type ToolResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, any> };

// "ana" exists in BOTH companies on purpose: the same user id must never share an object.
// Durable Object storage is NOT reset between tests, so every test gets fresh company ids (acme1, acme2...)
// and therefore fresh objects, exactly like a new company in production.
const who = (userId: string, orgId: string, role: "admin" | "member"): TenantContext => ({ userId, orgId, role, tier: "shared", dbBinding: null });
let run = 0;
let ANA: TenantContext, BO: TenantContext, ANA_AT_ZED: TenantContext;
// Object ids carry no readable name, so check by turning the expected name into its id.
const objectCount = async () => (await listDurableObjectIds(env.USER_STATE)).length;
const objectExists = async (name: string) =>
  (await listDurableObjectIds(env.USER_STATE)).some((id) => id.toString() === env.USER_STATE.idFromName(name).toString());

let nextId = 1;
async function rpc(method: string, params: Record<string, unknown>, who: TenantContext, name?: string) {
  const res = await runAs(who, () => handler(new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(name ? { "Mcp-Name": name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: { _meta: META, ...params } }),
  }), env, ctx));
  const body = (await res.json()) as { result?: any; error?: unknown };
  if (!body.result) throw new Error(JSON.stringify(body.error));
  return body.result;
}
const callOnce = (name: string, args: Record<string, unknown>, who: TenantContext = ANA): Promise<ToolResult> =>
  rpc("tools/call", { name, arguments: args }, who, name);
// Step 16: clear_draft (and remove_member, add_policy_document) ask for a confirmation first; this answers it like a user would.
const call = (name: string, args: Record<string, unknown>, who: TenantContext = ANA): Promise<ToolResult> => autoConfirm(callOnce, name, args, who);
const add = (product: string, quantity: number, extra: Record<string, unknown> = {}, who: TenantContext = ANA) =>
  call("add_to_draft", { product, quantity, ...extra }, who);
const stubFor = (who: TenantContext) => env.USER_STATE.get(env.USER_STATE.idFromName(userObjectName(who)));

// Answers the four statements of create_order the way the database would.
const fakeDatabase = () =>
  fakeQuery.mockImplementation(async (sql) => {
    if (sql === CREATE_ORDER_SQL.customer) return [{ customer_id: "7", name: "Buyer", city: "Lahore" }];
    if (sql === CREATE_ORDER_SQL.products) return [{ key: "rice", name: "Rice", product_id: "1", list_price: 10.5 }, { key: "tea", name: "Tea", product_id: "2", list_price: 4 }];
    if (sql === CREATE_ORDER_SQL.order) return [{ order_id: "99", order_no: "MCP-1", order_date: "2026-12-01" }];
    if (sql === CREATE_ORDER_SQL.items) return [{ product_id: "1", quantity: 3, unit_price: 10.5 }, { product_id: "2", quantity: 1, unit_price: 4 }];
    if (sql.includes("pg_advisory_xact_lock") || sql.includes("INSERT INTO events") || sql.includes("FROM company_settings")) return []; // step 15: order events
    throw new Error("unexpected SQL");
  });
const ordersSaved = () => fakeQuery.mock.calls.filter((c) => c[0] === CREATE_ORDER_SQL.order).length;

beforeEach(() => {
  run++;
  ANA = who("ana", `acme${run}`, "admin");
  BO = who("bo", `acme${run}`, "member");
  ANA_AT_ZED = who("ana", `zed${run}`, "admin");
  fakeQuery.mockReset();
  vi.mocked(forTenant).mockReset().mockImplementation((_ctx, fn) => fn(fakeQuery));
  fakeDatabase();
});

describe("the object's name", () => {
  it("is built from the company and the user, and two companies never share one", () => {
    expect(userObjectName(ANA)).toBe(`org:acme${run}:user:ana`);
    expect(userObjectName(ANA_AT_ZED)).toBe(`org:zed${run}:user:ana`);
    expect(userObjectName(ANA)).not.toBe(userObjectName(ANA_AT_ZED));
    expect(userObjectName(ANA)).not.toBe(userObjectName(BO));
    // A ':' could fake another company's prefix, so it is refused.
    expect(() => userObjectName({ orgId: "acme", userId: "x:y" })).toThrow();
    expect(() => userObjectName({ orgId: "a:b", userId: "x" })).toThrow();
    expect(() => userObjectName({ orgId: "acme", userId: "" })).toThrow();
  });

  it("a draft lands in the caller's own object only, and the same user id in another company has a separate draft", async () => {
    await add("Rice", 2, { customer_email: "buyer@example.com" });
    await add("Tea", 7, {}, ANA_AT_ZED);
    expect((await call("view_draft", {})).structuredContent).toMatchObject({ customerEmail: "buyer@example.com", lines: [{ product: "Rice", quantity: 2 }] });
    expect((await call("view_draft", {}, ANA_AT_ZED)).structuredContent).toMatchObject({ customerEmail: null, lines: [{ product: "Tea", quantity: 7 }] });
    expect((await call("view_draft", {}, BO)).structuredContent).toMatchObject({ lines: [] });
    for (const who of [ANA, BO, ANA_AT_ZED]) expect(await objectExists(userObjectName(who)), userObjectName(who)).toBe(true);
    expect(await objectExists(`org:acme${run}:user:zed`)).toBe(false);
  });

  it("no tool lets the caller choose the object: a user or company id in the input is refused", async () => {
    const before = await objectCount();
    for (const extra of [{ user_id: "bo" }, { userId: "bo" }, { org_id: "zed" }, { orgId: "zed" }, { name: "org:zed:user:ana" }]) {
      const r = await add("Rice", 1, extra);
      expect(r.isError, JSON.stringify(extra)).toBe(true);
    }
    expect((await call("view_draft", { user_id: "bo" })).isError).toBe(true);
    expect((await call("submit_draft", { org_id: "zed" })).isError).toBe(true);
    expect((await call("clear_draft", { user_id: "bo" })).isError).toBe(true);
    expect(await objectCount()).toBe(before); // refused before any object was touched
  });
});

describe("draft order over several calls", () => {
  it("builds up, merges the same product whatever its letter case, and survives between calls", async () => {
    await add("Rice", 2, { customer_email: "buyer@example.com" });
    await add("Tea", 1);
    const r = await add("RICE", 3);
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ lineCount: 2, totalUnits: 6, customerEmail: "buyer@example.com" });
    expect((await call("view_draft", {})).structuredContent!.lines).toEqual([{ product: "Rice", quantity: 5 }, { product: "Tea", quantity: 1 }]);
  });

  it("view_draft on nothing says so and writes nothing", async () => {
    const before = await objectCount();
    const r = await call("view_draft", {});
    expect(r.isError).toBeUndefined();
    expect(r.content[0]!.text).toContain("empty");
    expect(await objectCount()).toBe(before + 1); // the object is created by reading, but holds nothing
    expect(await runInDurableObject(stubFor(ANA), (_i, state) => state.storage.get("draft"))).toBeUndefined();
  });

  it("refuses bad input, too many lines and too many units, and changes nothing", async () => {
    for (const args of [{ product: "", quantity: 1 }, { product: "Rice", quantity: 0 }, { product: "Rice", quantity: 1.5 }, { product: "Rice", quantity: 1001 }, { product: "Rice", quantity: 1, customer_email: "nope" }]) {
      expect((await call("add_to_draft", args)).isError, JSON.stringify(args)).toBe(true);
    }
    expect((await call("view_draft", {})).structuredContent!.lineCount).toBe(0);
    await add("Rice", 1000);
    const over = await add("rice", 1);
    expect(over.isError).toBe(true);
    expect((await call("view_draft", {})).structuredContent!.lines).toEqual([{ product: "Rice", quantity: 1000 }]);
  });

  it("clear_draft empties the draft", async () => {
    await add("Rice", 1, { customer_email: "buyer@example.com" });
    expect((await call("clear_draft", {})).isError).toBeUndefined();
    expect((await call("view_draft", {})).structuredContent).toMatchObject({ customerEmail: null, lines: [] });
  });

  it("allows at most 20 lines", async () => {
    // Fill through the object itself so the rate limit (20 writes a minute) is not what stops us.
    await runInDurableObject(stubFor(ANA), async (obj: UserState) => {
      for (let i = 0; i < 20; i++) await obj.addToDraft({ product: `P${i}`, quantity: 1 });
    });
    const r = await add("One too many", 1);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("20 lines");
  });
});

describe("submit_draft", () => {
  it("saves the order from the draft with the caller's company, then clears the draft", async () => {
    await add("Rice", 3, { customer_email: "buyer@example.com" });
    await add("Tea", 1);
    const r = await call("submit_draft", {});
    expect(r.isError, r.content[0]?.text).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ orderNo: "MCP-1", customer: "Buyer", total: 35.5 });
    expect(fakeQuery.mock.calls.map((c) => c[1]![0])).toEqual([...Array(4).fill(ANA.orgId), `events:${ANA.orgId}`, ANA.orgId, ANA.orgId]); // four order statements, then the order.created event (lock, row, settings)
    expect(fakeQuery.mock.calls[0]![1]).toEqual([ANA.orgId, "buyer@example.com"]);
    expect((await call("view_draft", {})).structuredContent).toMatchObject({ lines: [] });
    expect(await runInDurableObject(stubFor(ANA), (_i, state) => state.storage.getAlarm())).toBeNull();
  });

  it("an empty draft or one with no customer saves nothing and says what to do", async () => {
    const empty = await call("submit_draft", {});
    expect(empty.isError).toBe(true);
    expect(empty.content[0]!.text).toContain("empty");
    await add("Rice", 1);
    const noCustomer = await call("submit_draft", {});
    expect(noCustomer.isError).toBe(true);
    expect(noCustomer.content[0]!.text).toContain("customer_email");
    expect(forTenant).not.toHaveBeenCalled();
    expect((await call("view_draft", {})).structuredContent!.lineCount).toBe(1);
  });

  it("keeps the draft when the order can't be saved (unknown product, or the database fails), so the user can retry", async () => {
    await add("Nothing", 1, { customer_email: "buyer@example.com" });
    fakeQuery.mockImplementation(async (sql) => {
      if (sql === CREATE_ORDER_SQL.customer) return [{ customer_id: "7", name: "Buyer", city: "Lahore" }];
      if (sql === CREATE_ORDER_SQL.products) return [];
      throw new Error("unexpected SQL");
    });
    const unknown = await call("submit_draft", {});
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain("Nothing");
    expect(unknown.content[0]!.text).toContain("draft is unchanged");
    expect((await call("view_draft", {})).structuredContent!.lineCount).toBe(1);

    fakeQuery.mockReset().mockRejectedValue(new Error("connect ECONNREFUSED ep-secret-host"));
    const down = await call("submit_draft", {});
    expect(down.isError).toBe(true);
    expect(down.content[0]!.text).not.toMatch(/ep-secret-host/);
    expect((await call("view_draft", {})).structuredContent!.lineCount).toBe(1);

    // The lock was released, so a retry after fixing things works.
    fakeQuery.mockReset();
    fakeDatabase();
    await call("clear_draft", {});
    await add("Rice", 3, { customer_email: "buyer@example.com" });
    expect((await call("submit_draft", {})).isError).toBeUndefined();
  });

  it("two submits at the same moment create ONE order", async () => {
    await add("Rice", 3, { customer_email: "buyer@example.com" });
    const inner = fakeQuery.getMockImplementation()!;
    fakeQuery.mockImplementation(async (sql, params) => { await new Promise((r) => setTimeout(r, 30)); return inner(sql, params); }); // keeps the first submit busy
    const [a, b] = await Promise.all([call("submit_draft", {}), call("submit_draft", {})]);
    expect([a.isError, b.isError].filter((e) => e === true)).toHaveLength(1);
    expect(ordersSaved()).toBe(1);
  });

  it("one person's submit never touches another person's draft", async () => {
    await add("Rice", 3, { customer_email: "buyer@example.com" });
    await add("Tea", 1, { customer_email: "zed-buyer@example.com" }, ANA_AT_ZED);
    await call("submit_draft", {});
    expect((await call("view_draft", {}, ANA_AT_ZED)).structuredContent).toMatchObject({ customerEmail: "zed-buyer@example.com", lineCount: 1 });
    expect((await call("submit_draft", {}, ANA_AT_ZED)).isError).toBeUndefined();
    expect(fakeQuery.mock.calls.map((c) => c[1]![0])).toEqual([...Array(4).fill(ANA.orgId), `events:${ANA.orgId}`, ANA.orgId, ANA.orgId, ...Array(4).fill(ANA_AT_ZED.orgId), `events:${ANA_AT_ZED.orgId}`, ANA_AT_ZED.orgId, ANA_AT_ZED.orgId]);
  });
});

describe("rate limit on write tools", () => {
  it("lets 20 write calls through, refuses the 21st with a wait time, and never writes for it", async () => {
    for (let i = 0; i < RATE_LIMIT; i++) expect((await add("Rice", 1)).isError, `call ${i + 1}`).toBeUndefined();
    const blocked = await add("Rice", 1);
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0]!.text).toMatch(/Rate limit reached.*20 write calls per minute.*Wait \d+ seconds/);
    expect((await call("view_draft", {})).structuredContent!.lines).toEqual([{ product: "Rice", quantity: RATE_LIMIT }]); // the 21st added nothing
  });

  it("covers every write tool, and does not count reads", async () => {
    for (let i = 0; i < RATE_LIMIT; i++) await call("clear_draft", {});
    for (const [name, args] of [
      ["add_to_draft", { product: "Rice", quantity: 1 }],
      ["clear_draft", {}],
      ["submit_draft", {}],
      ["create_order", { customer_email: "buyer@example.com", items: [{ product: "Rice", quantity: 1 }] }],
      ["update_company_settings", { currency: "EUR" }],
      ["update_company_playbook", { sales_targets: "x" }],
      ["invite_member", { email: "new@example.com", role: "member" }],
      ["remove_member", { email: "old@example.com" }],
      ["add_policy_document", { title: "Doc", text: "1. Rule" }],
    ] as [string, Record<string, unknown>][]) {
      const r = await call(name, args);
      expect(r.isError, name).toBe(true);
      expect(r.content[0]!.text, name).toContain("Rate limit reached");
    }
    expect(forTenant).not.toHaveBeenCalled();
    expect((await call("view_draft", {})).isError).toBeUndefined(); // reads are never limited
  });

  it("is counted per person: one user hitting the limit doesn't block another, in the same company or another", async () => {
    for (let i = 0; i < RATE_LIMIT; i++) await call("clear_draft", {});
    expect((await call("clear_draft", {})).isError).toBe(true);
    expect((await call("clear_draft", {}, BO)).isError).toBeUndefined();
    expect((await call("clear_draft", {}, ANA_AT_ZED)).isError).toBeUndefined();
  });

  it("starts a fresh window after a minute", async () => {
    for (let i = 0; i < RATE_LIMIT; i++) await call("clear_draft", {});
    expect((await call("clear_draft", {})).isError).toBe(true);
    await runInDurableObject(stubFor(ANA), (_i, state) => state.storage.put("rl", { start: Date.now() - 61_000, count: RATE_LIMIT }));
    expect((await call("clear_draft", {})).isError).toBeUndefined();
  });

  it("refuses the write (fails closed) when the counter can't be reached", async () => {
    const spy = vi.spyOn(env.USER_STATE, "get").mockImplementation(() => { throw new Error("object unavailable"); });
    try {
      const r = await call("clear_draft", {});
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toContain("nothing was changed");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("alarm", () => {
  it("is set when the draft changes and cleared when it is submitted or cleared", async () => {
    expect(await runInDurableObject(stubFor(ANA), (_i, state) => state.storage.getAlarm())).toBeNull();
    const before = Date.now();
    await add("Rice", 1);
    const at = await runInDurableObject(stubFor(ANA), (_i, state) => state.storage.getAlarm());
    expect(at).not.toBeNull();
    expect(at!).toBeGreaterThanOrEqual(before + DRAFT_TTL_MS);
    await call("clear_draft", {});
    expect(await runInDurableObject(stubFor(ANA), (_i, state) => state.storage.getAlarm())).toBeNull();
  });

  it("clears a draft that was left untouched for 24 hours", async () => {
    await add("Rice", 1, { customer_email: "buyer@example.com" });
    // Pretend the last change was 25 hours ago, then let the alarm fire.
    await runInDurableObject(stubFor(ANA), async (_i, state) => {
      const d = (await state.storage.get<{ touchedAt: number }>("draft"))!;
      await state.storage.put("draft", { ...d, touchedAt: Date.now() - 25 * 60 * 60 * 1000 });
    });
    expect(await runDurableObjectAlarm(stubFor(ANA))).toBe(true);
    expect(await runInDurableObject(stubFor(ANA), (_i, state) => state.storage.get("draft"))).toBeUndefined();
  });

  it("keeps a draft that was touched recently when the alarm fires", async () => {
    await add("Rice", 1);
    expect(await runDurableObjectAlarm(stubFor(ANA))).toBe(true);
    expect((await call("view_draft", {})).structuredContent!.lineCount).toBe(1);
  });

  it("never shows an expired draft even before the alarm has run", async () => {
    await add("Rice", 1);
    await runInDurableObject(stubFor(ANA), async (_i, state) => {
      const d = (await state.storage.get<{ touchedAt: number }>("draft"))!;
      await state.storage.put("draft", { ...d, touchedAt: Date.now() - 25 * 60 * 60 * 1000 });
    });
    expect((await call("view_draft", {})).structuredContent!.lineCount).toBe(0);
  });
});

describe("tool annotations", () => {
  it("say what each draft tool does", async () => {
    const { tools } = await rpc("tools/list", {}, ANA);
    const by = (n: string) => (tools as { name: string; annotations: Record<string, boolean> }[]).find((t) => t.name === n)!.annotations;
    expect(by("view_draft")).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    expect(by("add_to_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(by("clear_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    expect(by("submit_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
  });
});
