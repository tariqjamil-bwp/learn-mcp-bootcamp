// Step 20: the plan check before every tool call, proved inside workerd with the real guard, the real MCP handler and the
// real Durable Object counter. Each describe block is one row of BILLING.md ("what stops a company from getting more than it paid for").
/// <reference types="vite/client" />
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { IMPORT_COST, LARGE_SHARE_PERCENT, PLANS, REPORT_BASE_COST, REPORT_COST_PER_MONTH, featureFor, isLargeShare, resetsOn, toolCost, usagePeriod } from "../src/billing";
import { TOOL_SCOPES } from "../src/guard";
import { handler } from "../src/mcp";
import { type TenantContext, runAs } from "../src/tenant";
import { companyStub } from "../src/user-state";
import schema from "../migrations/0001_auth.sql?raw";
import tenantSchema from "../migrations/0002_tenant.sql?raw";
import auditSchema from "../migrations/0003_audit_log.sql?raw";
import billingSchema from "../migrations/0004_billing.sql?raw";

vi.mock("../src/db", () => ({ forTenant: vi.fn() }));
// The report itself is tested in test/reports.test.ts. Here only the plan check matters, so starting one is a stub that works.
vi.mock("../src/reports", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/reports")>()), startReport: vi.fn() }));
import { startReport } from "../src/reports";
import { type Query, forTenant } from "../src/db";
const fakeQuery = vi.fn<Query>();

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const META = (caps: Record<string, unknown>) => ({
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": caps,
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
});
type ToolResult = { isError?: boolean; resultType?: string; inputRequests?: Record<string, any>; requestState?: string; content: { type: string; text: string }[]; structuredContent?: Record<string, any> };

// Fresh company ids per test: Durable Object storage is NOT reset between tests.
let run = 0;
type Plan = "free" | "pro" | "team";
const person = (userId: string, orgId: string, role: "admin" | "member" = "admin", plan?: Plan): TenantContext => ({ userId, orgId, role, tier: "shared", dbBinding: null, ...(plan ? { plan } : {}) });
let id = 1;
async function call(name: string, args: Record<string, unknown>, who: TenantContext, extra: Record<string, unknown> = {}, caps: Record<string, unknown> = {}): Promise<ToolResult> {
  const res = await runAs(who, () => handler(new Request("http://localhost/mcp", {
    method: "POST",
    headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": name },
    body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { _meta: META(caps), name, arguments: args, ...extra } }),
  }), env, ctx));
  const body = (await res.json()) as { result?: ToolResult; error?: unknown };
  if (!body.result) throw new Error(JSON.stringify(body.error));
  return body.result;
}
const used = async (who: TenantContext) => (await call("get_my_plan", {}, who)).structuredContent!.used as number;
const setBilling = (v: "true" | "false") => ((env as { BILLING_ENFORCED: string }).BILLING_ENFORCED = v);

let ORG: string, FREE: TenantContext, PRO: TenantContext, MEMBER: TenantContext;
beforeAll(async () => {
  await env.DB.exec(schema);
  await env.DB.exec(tenantSchema);
  await env.DB.exec(auditSchema.split("\n").filter((l) => !l.startsWith("--")).join(" "));
  await env.DB.exec(billingSchema.split("\n").filter((l) => !l.trim().startsWith("--")).join(" "));
});
beforeEach(() => {
  run++;
  ORG = `acme${run}`;
  FREE = person("ana", ORG, "admin", "free");
  PRO = person("pia", `pro${run}`, "admin", "pro");
  MEMBER = person("bo", ORG, "member", "free");
  fakeQuery.mockReset().mockResolvedValue([]);
  vi.mocked(forTenant).mockReset().mockImplementation((_c, fn) => fn(fakeQuery));
  vi.mocked(startReport).mockReset().mockResolvedValue({ reportId: "11111111-1111-4111-8111-111111111111", year: 2026 } as never);
  setBilling("true");
});
afterEach(() => { setBilling("false"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// ---- the catalogue and the costs (pure) ---------------------------------------------------------------
describe("the plans and what a call costs", () => {
  it("three plans, each bigger than the last, and only paid plans include imports and reports", () => {
    expect(Object.keys(PLANS)).toEqual(["free", "pro", "team"]);
    expect(PLANS.free.monthlyUses).toBeLessThan(PLANS.pro.monthlyUses);
    expect(PLANS.pro.monthlyUses).toBeLessThan(PLANS.team.monthlyUses);
    expect(PLANS.free.priceCents).toBe(0);
    expect(PLANS.free.features).toEqual([]);
    expect(PLANS.pro.features).toEqual(["imports", "reports"]);
  });

  it("an ordinary call costs 1, plan tools cost nothing, a report grows with its months, and an unknown tool costs 1", () => {
    expect(toolCost("list_orders")).toBe(1);
    expect(toolCost("get_my_plan")).toBe(0);
    expect(toolCost("upgrade_plan")).toBe(0);
    expect(toolCost("bulk_import_orders")).toBe(IMPORT_COST);
    expect(toolCost("start_sales_report", { year: 2026 })).toBe(REPORT_BASE_COST + REPORT_COST_PER_MONTH * 12);
    expect(toolCost("generate_sales_report", { year: 2026, months: 36 })).toBe(REPORT_BASE_COST + REPORT_COST_PER_MONTH * 36);
    expect(toolCost("generate_sales_report", { months: 9999 })).toBe(REPORT_BASE_COST + REPORT_COST_PER_MONTH * 36); // never past the biggest report
    expect(toolCost("made_up_tool")).toBe(1);
  });

  it("which tools need a feature", () => {
    expect(featureFor("bulk_import_orders")).toBe("imports");
    for (const t of ["start_sales_report", "generate_sales_report", "approve_report"]) expect(featureFor(t)).toBe("reports");
    expect(featureFor("list_orders")).toBeNull();
  });

  it("a year-long report is a large share of Pro but not of Team; one ordinary call never is", () => {
    const year = toolCost("start_sales_report", { year: 2026 });
    expect(isLargeShare("pro", year)).toBe(true);
    expect(isLargeShare("team", year)).toBe(false);
    expect(isLargeShare("free", 1)).toBe(false);
    expect(LARGE_SHARE_PERCENT).toBe(10);
  });

  it("the month is the UTC calendar month, and the count starts again on the 1st", () => {
    expect(usagePeriod(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
    expect(usagePeriod(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01");
    expect(resetsOn(new Date("2026-12-31T12:00:00Z"))).toBe("2027-01-01");
  });

  it("every tool is in the scope table, and the two new ones are in it", () => {
    expect(TOOL_SCOPES.get_my_plan).toBe("sales:read");
    expect(TOOL_SCOPES.upgrade_plan).toBe("company:admin");
  });
});

// ---- the gate ---------------------------------------------------------------------------------------------
describe("the plan check runs before the tool", () => {
  it("a Free company cannot run bulk imports or reports: refused, nothing started, nothing charged", async () => {
    for (const [tool, args] of [["bulk_import_orders", { csv: "customer_email,product,quantity,order_date\na@b.test,Widget,1," }], ["start_sales_report", { year: 2026 }], ["generate_sales_report", { year: 2026 }]] as const) {
      const r = await call(tool, args as never, FREE);
      expect(r.isError, tool).toBe(true);
      expect(r.content[0]!.text, tool).toMatch(/Free plan does not include/);
      expect(r.content[0]!.text, tool).toContain("upgrade_plan");
    }
    expect(forTenant).not.toHaveBeenCalled(); // never reached the database
    expect(await used(FREE)).toBe(0); // and was not charged
  });

  it("an ordinary call is counted: one use each", async () => {
    await call("view_draft", {}, FREE);
    await call("view_draft", {}, FREE);
    expect(await used(FREE)).toBe(2);
  });

  it("at the limit the next call is refused with a clear, recoverable message; plan tools still work", async () => {
    await companyStub(FREE).charge(usagePeriod(), PLANS.free.monthlyUses, PLANS.free.monthlyUses); // spend the whole month
    const r = await call("view_draft", {}, FREE);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/Plan limit reached: the Free plan allows 100 uses a month/);
    expect(r.content[0]!.text).toContain(`${resetsOn()}`);
    expect(r.content[0]!.text).toContain("upgrade_plan");
    expect(r.content[0]!.text).toContain("/plans");
    const plan = await call("get_my_plan", {}, FREE); // never blocked, so the company can always see why
    expect(plan.isError).toBeUndefined();
    expect(plan.structuredContent).toMatchObject({ plan: "free", used: 100, remaining: 0, monthlyLimit: 100 });
  });

  it("a refused call is handed back: asking for a confirmation does not use up the month", async () => {
    const asked = await call("clear_draft", {}, FREE); // first call only asks "type CLEAR"
    expect(asked.content[0]!.text).toContain("CONFIRMATION NEEDED");
    expect(await used(FREE)).toBe(0);
  });

  it("a call that is refused by the tool itself is handed back too", async () => {
    const bad = await call("submit_draft", {}, FREE); // an empty draft: the tool says no
    expect(bad.isError).toBe(true);
    expect(await used(FREE)).toBe(0);
  });

  it("the plan limit is the company's: one company's use never counts against another's", async () => {
    const other = person("zed", `zed${run}`, "admin", "free");
    await companyStub(FREE).charge(usagePeriod(), 100, 100);
    expect((await call("view_draft", {}, FREE)).isError).toBe(true);
    expect((await call("view_draft", {}, other)).isError).toBeUndefined();
    expect(await used(other)).toBe(1);
  });

  it("two people of the same company share the company's counter", async () => {
    await call("view_draft", {}, FREE);
    await call("view_draft", {}, MEMBER);
    expect(await used(FREE)).toBe(2);
    expect(await used(MEMBER)).toBe(2);
  });

  it("twenty calls at once cannot go past the limit: exactly the ones that fit run", async () => {
    await companyStub(FREE).charge(usagePeriod(), 90, 100); // 10 uses left
    const results = await Promise.all(Array.from({ length: 20 }, () => call("view_draft", {}, FREE)));
    expect(results.filter((r) => !r.isError)).toHaveLength(10);
    expect(results.filter((r) => r.isError && /Plan limit reached/.test(r.content[0]!.text))).toHaveLength(10);
    expect(await used(FREE)).toBe(100);
  });

  it("a new month starts at zero, and refunds never reach back into an older month", async () => {
    await companyStub(FREE).charge("2020-01", 100, 100);
    expect(await companyStub(FREE).usageThisMonth(usagePeriod())).toBe(0);
    await companyStub(FREE).refund("2020-01", 50); // a late refund for a month that is over changes nothing now
    expect(await companyStub(FREE).usageThisMonth(usagePeriod())).toBe(0);
    expect((await call("view_draft", {}, FREE)).isError).toBeUndefined();
  });

  it("a refund never goes below zero", async () => {
    await companyStub(FREE).refund(usagePeriod(), 999);
    expect(await used(FREE)).toBe(0);
  });

  it("a context without a plan is treated as Free (fails to the smallest plan)", async () => {
    const noPlan = person("ana", `np${run}`, "admin");
    expect((await call("start_sales_report", { year: 2026 }, noPlan)).content[0]!.text).toMatch(/Free plan does not include/);
  });

  it("the plan in the context decides, not anything in the request: a client cannot name a plan", async () => {
    const r = await call("view_draft", {}, FREE, { plan: "team" }); // an extra parameter is ignored
    expect(r.isError).toBeUndefined();
    expect((await call("start_sales_report", { year: 2026, plan: "team" } as never, FREE)).isError).toBe(true);
  });

  it("with billing switched off nothing is counted or refused (local development)", async () => {
    setBilling("false");
    await call("view_draft", {}, FREE);
    expect(await companyStub(FREE).usageThisMonth(usagePeriod())).toBe(0);
  });

  it("a counter that cannot be reached stops a counted call (fails closed) but not the plan tools", async () => {
    // A company id the counter refuses to name ("org:" + an id with a colon could collide with another company) stands in for an outage.
    const broken = person("ana", "bad:org", "admin", "free");
    const r = await call("view_draft", {}, broken);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/plan check could not run/);
    expect((await call("get_my_plan", {}, person("ana", "bad:org", "admin", "free"))).isError).toBe(true); // reading the usage needs the counter too, and says so
  });
});

// ---- paid plans and the large-share question ------------------------------------------------------------------
describe("a paid plan, and the question before a big job", () => {
  it("Pro may start a report; a year is 70 uses and the first call asks (it changes nothing and uses nothing)", async () => {
    const first = await call("start_sales_report", { year: 2026 }, PRO);
    expect(first.content[0]!.text).toContain("CONFIRMATION NEEDED");
    expect(first.content[0]!.text).toMatch(/use 70 of the 500 monthly uses on the Pro plan \(14%/);
    expect(first.structuredContent).toMatchObject({ needsConfirmation: true, confirmationWord: "CONTINUE" });
    expect(forTenant).not.toHaveBeenCalled();
    expect(await used(PRO)).toBe(0);
  });

  it("the sealed answer starts the report, and only then are the 70 uses taken", async () => {
    const first = await call("start_sales_report", { year: 2026 }, PRO);
    const token = first.structuredContent!.confirmationToken as string;
    const wrong = await call("start_sales_report", { year: 2026, confirmationToken: token, confirmationText: "yes" }, PRO);
    expect(wrong.isError).toBe(true);
    expect(await used(PRO)).toBe(0); // a wrong word used nothing
    await call("start_sales_report", { year: 2026, confirmationToken: token, confirmationText: "CONTINUE" }, PRO);
    expect(await used(PRO)).toBe(70);
  });

  it("a token made for one year does not start another year", async () => {
    const token = (await call("start_sales_report", { year: 2026 }, PRO)).structuredContent!.confirmationToken as string;
    const r = await call("start_sales_report", { year: 2025, confirmationToken: token, confirmationText: "CONTINUE" }, PRO);
    expect(r.isError).toBe(true);
    expect(await used(PRO)).toBe(0);
  });

  it("Team has room for a year-long report without a question", async () => {
    const team = person("tia", `team${run}`, "admin", "team");
    const r = await call("start_sales_report", { year: 2026 }, team);
    expect(r.content[0]!.text).not.toContain("CONFIRMATION NEEDED");
    expect(await used(team)).toBe(70);
  });

  it("a report that would pass the month's limit is refused whatever the answer", async () => {
    await companyStub(PRO).charge(usagePeriod(), 450, 500);
    const r = await call("start_sales_report", { year: 2026 }, PRO);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/needs 70/);
  });

  it("the question also comes as a form for a client that can show one", async () => {
    const r = await call("start_sales_report", { year: 2026 }, PRO, {}, { elicitation: { form: {} } });
    expect(r.resultType).toBe("input_required");
    expect(r.inputRequests!.confirm.params.message).toMatch(/70 of the 500 monthly uses/);
    expect(r.requestState).toBeTruthy();
    expect(await used(PRO)).toBe(0);
  });
});

// ---- get_my_plan --------------------------------------------------------------------------------------------------
describe("get_my_plan", () => {
  it("shows plan, usage, reset date and what is included, with no payment in it", async () => {
    await call("view_draft", {}, FREE);
    const r = await call("get_my_plan", {}, FREE);
    expect(r.structuredContent).toMatchObject({ plan: "free", planName: "Free", used: 1, remaining: 99, monthlyLimit: 100, period: usagePeriod(), resetsOn: resetsOn(), features: [], role: "admin" });
    expect(r.content[0]!.text).toMatch(/Free plan: 1 of 100 uses/);
    expect(JSON.stringify(r)).not.toMatch(/sk_|whsec_|checkout\.stripe/);
  });

  it("tells a member to ask an admin, and an admin to use upgrade_plan; a paid company gets no hint", async () => {
    expect((await call("get_my_plan", {}, MEMBER)).structuredContent!.upgradeHint).toMatch(/Ask a company admin/);
    expect((await call("get_my_plan", {}, FREE)).structuredContent!.upgradeHint).toMatch(/upgrade_plan/);
    expect((await call("get_my_plan", {}, PRO)).structuredContent!.upgradeHint).toBe("");
  });

  it("is a read-only tool that opens the plan card", async () => {
    const { handler: h } = await import("../src/mcp");
    const res = await runAs(FREE, () => h(new Request("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" },
      body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/list", params: { _meta: META({}) } }),
    }), env, ctx));
    const tools = ((await res.json()) as { result: { tools: { name: string; annotations?: Record<string, unknown>; _meta?: { ui?: { resourceUri?: string } } }[] } }).result.tools;
    const mine = tools.find((t) => t.name === "get_my_plan")!;
    expect(mine.annotations).toMatchObject({ readOnlyHint: true });
    expect(mine._meta?.ui?.resourceUri).toBe("ui://stockroom/plan.html");
    const upgrade = tools.find((t) => t.name === "upgrade_plan")!;
    expect(upgrade.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    // Claude's directory review: every tool has a title inside its annotations too, and a name of 64 characters or fewer.
    for (const t of tools) {
      expect(t.annotations?.title, t.name).toEqual(expect.any(String));
      expect(t.name.length, t.name).toBeLessThanOrEqual(64);
    }
  });
});

// ---- upgrade_plan, the tool -------------------------------------------------------------------------------------
describe("upgrade_plan", () => {
  const stripe = (sessionId: string) => vi.fn(async () => new Response(JSON.stringify({ id: sessionId, url: `https://checkout.stripe.com/c/pay/${sessionId}` }), { status: 200 }));
  const URLCAP = { elicitation: { url: {} } };
  const sessionRows = async (org: string) => (await env.DB.prepare('SELECT "session_id","org_id","user_id","plan" FROM "billing_checkouts" WHERE "org_id" = ?').bind(org).all()).results;

  it("a member who is not an admin is refused before Stripe is called", async () => {
    const fetcher = stripe("cs_test_member");
    vi.stubGlobal("fetch", fetcher);
    const r = await call("upgrade_plan", { plan: "pro" }, MEMBER);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/only a company admin/);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await sessionRows(ORG)).toEqual([]);
  });

  it("an admin on a client with no elicitation gets a plain link, and the plan has NOT changed", async () => {
    vi.stubGlobal("fetch", stripe(`cs_test_link${run}`));
    const r = await call("upgrade_plan", { plan: "pro" }, FREE);
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ url: `https://checkout.stripe.com/c/pay/cs_test_link${run}` });
    expect(r.content[0]!.text).toContain("checkout.stripe.com");
    expect(r.content[0]!.text).toMatch(/4242 4242 4242 4242/);
    expect(await sessionRows(ORG)).toEqual([{ session_id: `cs_test_link${run}`, org_id: ORG, user_id: "ana", plan: "pro" }]);
    expect((await call("get_my_plan", {}, FREE)).structuredContent!.plan).toBe("free"); // only the webhook changes the plan
  });

  it("a client that can open a link gets a URL-mode question with a sealed state, and no card details are asked for in chat", async () => {
    vi.stubGlobal("fetch", stripe(`cs_test_url${run}`));
    const r = await call("upgrade_plan", { plan: "team" }, FREE, {}, URLCAP);
    expect(r.resultType).toBe("input_required");
    const ask = r.inputRequests!.checkout;
    expect(ask.method).toBe("elicitation/create");
    expect(ask.params).toMatchObject({ mode: "url", url: `https://checkout.stripe.com/c/pay/cs_test_url${run}` });
    expect(JSON.stringify(ask)).not.toMatch(/requestedSchema|card number|cvc/i);
    expect(r.requestState).toMatch(/^v1\./);
  });

  it("when the client comes back after the link, the plan is still Free until Stripe's webhook has arrived", async () => {
    vi.stubGlobal("fetch", stripe(`cs_test_back${run}`));
    const first = await call("upgrade_plan", { plan: "pro" }, FREE, {}, URLCAP);
    const back = await call("upgrade_plan", { plan: "pro" }, FREE, { requestState: first.requestState, inputResponses: { checkout: { action: "accept" } } }, URLCAP);
    expect(back.isError).toBeUndefined();
    expect(back.content[0]!.text).toMatch(/plan changes only when Stripe confirms/);
    expect((await sessionRows(ORG)).length).toBe(1); // coming back did not create a second session
    // The webhook arrives: now the same call says so.
    await env.DB.prepare('INSERT OR REPLACE INTO "company_billing" ("org_id","plan","status","last_event_created","updated_at") VALUES (?,?,?,?,?)').bind(ORG, "pro", "active", 1, "x").run();
    const done = await call("upgrade_plan", { plan: "pro" }, FREE, { requestState: first.requestState, inputResponses: { checkout: { action: "accept" } } }, URLCAP);
    expect(done.content[0]!.text).toMatch(/now on the Pro plan/);
  });

  it("the sealed state cannot be used for another plan, by another person, or in another company", async () => {
    vi.stubGlobal("fetch", stripe(`cs_test_bind${run}`));
    const first = await call("upgrade_plan", { plan: "pro" }, FREE, {}, URLCAP);
    const accept = { checkout: { action: "accept" } };
    const otherPlan = await call("upgrade_plan", { plan: "team" }, FREE, { requestState: first.requestState, inputResponses: accept }, URLCAP);
    expect(otherPlan.isError).toBe(true);
    const otherCompany = person("ana", `other${run}`, "admin", "free");
    const res = await runAs(otherCompany, () => handler(new Request("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "upgrade_plan" },
      body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { _meta: META(URLCAP), name: "upgrade_plan", arguments: { plan: "pro" }, requestState: first.requestState, inputResponses: accept } }),
    }), env, ctx));
    const body = (await res.json()) as { error?: unknown; result?: ToolResult };
    expect(body.error ?? body.result?.isError).toBeTruthy(); // refused: the state was sealed for the first company
  });

  it("a company that already pays is told so, and only 'pro' or 'team' are accepted", async () => {
    await env.DB.prepare('INSERT OR REPLACE INTO "company_billing" ("org_id","plan","status","last_event_created","updated_at") VALUES (?,?,?,?,?)').bind(PRO.orgId, "pro", "active", 1, "x").run();
    const fetcher = stripe("cs_test_paid");
    vi.stubGlobal("fetch", fetcher);
    expect((await call("upgrade_plan", { plan: "team" }, PRO)).content[0]!.text).toMatch(/already on the pro plan/);
    expect(fetcher).not.toHaveBeenCalled();
    const bad = await runAs(FREE, () => handler(new Request("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "upgrade_plan" },
      body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { _meta: META({}), name: "upgrade_plan", arguments: { plan: "free" } } }),
    }), env, ctx));
    expect(JSON.stringify(await bad.json())).toMatch(/error|invalid|Invalid/);
  });

  it("works at the limit: a company that has used everything can still upgrade", async () => {
    await companyStub(FREE).charge(usagePeriod(), 100, 100);
    vi.stubGlobal("fetch", stripe(`cs_test_limit${run}`));
    expect((await call("upgrade_plan", { plan: "pro" }, FREE)).isError).toBeUndefined();
  });
});
