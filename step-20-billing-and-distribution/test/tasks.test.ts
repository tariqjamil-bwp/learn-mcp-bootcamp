// Step 14: the report as an MCP task, on a real Postgres (PGlite), a fake D1 and a fake Workflow binding.
// The four task requests go through the real handler (src/mcp.ts -> withTasks -> src/tasks.ts); the Workflow
// body (runSalesReport) is the real one, driven by a fake step that can park, answer and replay.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pg = vi.hoisted(() => ({ db: null as unknown as import("@electric-sql/pglite").PGlite, role: "stockroom_app" }));
vi.mock("pg", () => ({
  Client: class {
    async connect() { await pg.db.exec(`SET ROLE ${pg.role}`); }
    query(text: string, params: unknown[] = []) { return pg.db.query(text, params); }
    async end() { await pg.db.exec("RESET ROLE"); }
  },
}));
import { env } from "cloudflare:workers";
import { CONFIRM_EVENT, type ReportParams, type ReportStep, mergePartials, periodBounds, runSalesReport, startReport } from "../src/reports";
import { handler } from "../src/mcp";
import { TASKS_EXTENSION, reportIdFromTaskId, taskFromView } from "../src/tasks";
import { type TenantContext, runAs } from "../src/tenant";
import { reportRunId } from "../src/tenant-names";

type Run = { params: ReportParams; events: { type: string; payload: unknown }[]; status: string };
const workflow = env.REPORT_WORKFLOW as unknown as { _runs(): Map<string, Run>; _reset(): void };
const admin = async (sql: string, params: unknown[] = []) => (await pg.db.query<Record<string, unknown>>(sql, params)).rows;
const ctxOf = (orgId: string, userId: string, role: "admin" | "member" = "member"): TenantContext => ({ orgId, userId, role, tier: "shared", dbBinding: null });
const rowOf = async (reportId: string) => (await admin("SELECT * FROM reports WHERE report_id = $1::uuid", [reportId]))[0]!;

// A fake D1: who is a member of which company.
const members = new Map<string, string>();
const fakeDb = {
  prepare(sql: string) {
    return {
      bind: (...args: unknown[]) => {
        const rows = () => {
          if (sql.includes('FROM "member"')) { const role = members.get(`${args[1]}|${args[0]}`); return role ? [{ role }] : []; }
          if (sql.includes('FROM "tenant"')) return [];
          throw new Error(`fake D1: unexpected SQL ${sql}`);
        };
        return { rows, first: async () => rows()[0] ?? null };
      },
    };
  },
  batch: async (statements: { rows(): unknown[] }[]) => statements.map((s) => ({ results: s.rows() })),
} as unknown as D1Database;

// A fake Workflow step (see reports.test.ts): finished steps replay from a cache, waitForEvent takes an event the test sent.
class FakeStep {
  cache = new Map<string, unknown>();
  executed: string[] = [];
  pendingEvent: { type: string; payload: unknown } | null = null;
  beforeEvent: ((type: string) => void | Promise<void>) | null = null; // what happens in the world while the run is parked
  async do(name: string, a: unknown, b?: unknown): Promise<unknown> {
    const fn = (typeof a === "function" ? a : b) as () => Promise<unknown>;
    if (this.cache.has(name)) return structuredClone(this.cache.get(name));
    this.executed.push(name);
    const out = await fn();
    this.cache.set(name, structuredClone(out));
    return out;
  }
  async waitForEvent(name: string, options: { type: string }): Promise<unknown> {
    await this.beforeEvent?.(options.type);
    if (!this.pendingEvent || this.pendingEvent.type !== options.type) throw new Error("waitForEvent timed out");
    return { payload: this.pendingEvent.payload, type: options.type, timestamp: new Date() };
  }
}
const asStep = (s: FakeStep) => s as unknown as ReportStep;

async function order(org: string, no: string, email: string, date: string, qty: number) {
  await admin("INSERT INTO orders (org_id, order_no, customer_id, order_date) SELECT $1, $2, customer_id, $4::date FROM customers WHERE org_id = $1 AND email = $3", [org, no, email, date]);
  await admin(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
               SELECT $1, o.order_id, p.product_id, $3, p.list_price FROM orders o, products p WHERE o.org_id = $1 AND o.order_no = $2 AND p.org_id = $1`, [org, no, qty]);
}

beforeAll(async () => {
  pg.db = new PGlite({ extensions: { vector } });
  for (const file of readdirSync("db/migrations").sort()) await pg.db.exec(readFileSync(`db/migrations/${file}`, "utf8"));
  for (const [org, price] of [["acme", 10], ["zed", 99]] as const) {
    await admin("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, 'Lahore')", [org, `Ana ${org}`, `ana@${org}.test`]);
    await admin("INSERT INTO categories (org_id, name) VALUES ($1, 'Tools')", [org]);
    await admin("INSERT INTO products (org_id, category_id, name, list_price) SELECT $1, category_id, 'Widget', $2 FROM categories WHERE org_id = $1", [org, price]);
  }
  await order("acme", "A1", "ana@acme.test", "2026-03-10", 2); // 20.00, inside a 12-month report for 2026
  await order("acme", "A2", "ana@acme.test", "2025-02-10", 3); // 30.00, only inside an 18-month report ending Dec 2026 (Jul 2025 on)? No: Feb 2025 is outside both
  await order("acme", "A3", "ana@acme.test", "2025-09-10", 5); // 50.00, inside the 18-month report only
  await order("zed", "Z1", "ana@zed.test", "2026-03-10", 7);
}, 60_000);

beforeEach(() => {
  pg.role = "stockroom_app";
  workflow._reset();
  members.clear();
});

// ---- helpers to talk to the real handler -------------------------------------------------------
let nextId = 1;
const CAPS = { extensions: { [TASKS_EXTENSION]: {} } };
async function rpc(method: string, params: Record<string, unknown>, ctx: TenantContext, optedIn = true) {
  const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": optedIn ? CAPS : {}, "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" } };
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: { _meta, ...params } }),
  });
  const exec = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const res = await runAs(ctx, () => handler(request, {} as Env, exec));
  return (await res.json()) as { result?: Record<string, any>; error?: { code: number; message: string } };
}
// A fresh user each time: the rate limit counts per user.
function person(org: string, role: "admin" | "member" = "member") {
  const ctx = ctxOf(org, `u-${Math.random().toString(36).slice(2)}`, role);
  members.set(`${org}|${ctx.userId}`, role);
  return ctx;
}
async function startTask(ctx: TenantContext, args: Record<string, unknown> = { year: 2026 }) {
  const r = await rpc("tools/call", { name: "generate_sales_report", arguments: args }, ctx);
  return r.result as Record<string, any>;
}
const run = (taskId: string) => workflow._runs().get(taskId)!;
const getTask = (taskId: string, ctx: TenantContext) => rpc("tasks/get", { taskId }, ctx);

describe("starting a task", () => {
  it("server/discover says the server supports the Tasks extension", async () => {
    const r = await rpc("server/discover", {}, person("acme"));
    expect(r.result?.capabilities?.extensions).toHaveProperty(TASKS_EXTENSION);
  });

  it("a client that opted in gets a task handle at once: the id is the Workflow run's name, the row and the run exist", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx, { year: 2026, org_id: "zed", user_id: "user-zed" });
    expect(t).toMatchObject({ resultType: "task", status: "working", pollIntervalMs: expect.any(Number), ttlMs: expect.any(Number) });
    const reportId = reportIdFromTaskId(ctx, t.taskId)!;
    expect(t.taskId).toBe(reportRunId(ctx, reportId));
    expect(await rowOf(reportId)).toMatchObject({ org_id: "acme", started_by: ctx.userId, report_months: 12 });
    expect(run(t.taskId).params).toMatchObject({ envelope: { orgId: "acme", userId: ctx.userId }, reportId, year: 2026, months: 12 });
  });

  it("a client that did not opt in gets the step 13 answer (a report id), and no task", async () => {
    const ctx = person("acme");
    const raw = await rpc("tools/call", { name: "generate_sales_report", arguments: { year: 2026 } }, ctx, false);
    const r = raw.result!;
    expect(r.resultType).not.toBe("task");
    expect(r.structuredContent).toMatchObject({ reportId: expect.any(String), state: "running", months: 12 });
    expect(workflow._runs().size).toBe(1);
  });

  it("without Tasks support a report over 12 months is refused before anything starts", async () => {
    const r = (await rpc("tools/call", { name: "generate_sales_report", arguments: { year: 2026, months: 18 } }, person("acme"), false)).result!;
    expect(r.isError).toBe(true);
    expect(workflow._runs().size).toBe(0);
  });

  it("bad arguments are a JSON-RPC error and start nothing", async () => {
    const r = await rpc("tools/call", { name: "generate_sales_report", arguments: { year: "2026", months: 99 } }, person("acme"));
    expect(r.error?.code).toBe(-32602);
    expect(workflow._runs().size).toBe(0);
  });
});

describe("tasks/get: status and result", () => {
  it("working, then completed with the report as the tool's result", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx);
    expect((await getTask(t.taskId, ctx)).result).toMatchObject({ resultType: "complete", status: "working" });

    // The Workflow runs and parks at the approval wait: the numbers are saved, nobody has published them.
    const step = new FakeStep();
    let done: Record<string, any> = {};
    step.beforeEvent = async (type) => {
      if (type === "approval") done = (await getTask(t.taskId, ctx)).result!;
      throw new Error("parked");
    };
    await runSalesReport(run(t.taskId).params, asStep(step), fakeDb, { pageSize: 1 });
    expect(done).toMatchObject({ resultType: "complete", status: "completed" });
    expect(done.statusMessage).toContain("NOT published");
    expect(done.result.structuredContent.report).toMatchObject({ state: "waiting_for_approval", summary: { orders: 1, revenue: 20 } });
    expect(done.result.content[0].text).toContain("Year 2026");
    expect(JSON.stringify(done)).not.toContain("zed");
  });

  it("progress shows in the status message while it works", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx);
    const reportId = reportIdFromTaskId(ctx, t.taskId)!;
    await admin("UPDATE reports SET pages_total = 5, pages_done = 2 WHERE report_id = $1::uuid", [reportId]);
    expect((await getTask(t.taskId, ctx)).result!.statusMessage).toBe("Reading orders: 2 of 5 pages.");
  });

  it("a report that failed is a failed task whose error is a fixed sentence", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx);
    const reportId = reportIdFromTaskId(ctx, t.taskId)!;
    await admin("UPDATE reports SET status = 'failed', reason = 'The report could not be completed. Start it again.' WHERE report_id = $1::uuid", [reportId]);
    expect((await getTask(t.taskId, ctx)).result).toMatchObject({ status: "failed", error: { message: "The report could not be completed. Start it again." } });
  });
});

describe("tenant isolation: a task id from another company", () => {
  it("is refused by tasks/get, tasks/update and tasks/cancel, exactly like an id that does not exist, and changes nothing", async () => {
    const acme = person("acme");
    const zed = person("zed");
    const t = await startTask(acme, { year: 2026, months: 18 });
    const unknown = reportRunId(zed, "11111111-1111-4111-8111-111111111111");
    const forged = `org_zed_report_${reportIdFromTaskId(acme, t.taskId)}`; // zed's name, acme's report id
    for (const taskId of [t.taskId, forged, unknown, "nonsense", ""]) {
      const get = await getTask(taskId, zed);
      const update = await rpc("tasks/update", { taskId, inputResponses: { confirm_size: { action: "accept", content: { confirm: true } } } }, zed);
      const cancel = await rpc("tasks/cancel", { taskId }, zed);
      for (const r of [get, update, cancel]) expect(r.error?.code, taskId).toBe(-32602);
      // Same words for "not yours" and "not there": nobody can tell which ids exist.
      expect(get.error?.message).toBe((await getTask(unknown, zed)).error?.message);
      expect(JSON.stringify([get, update, cancel])).not.toContain("acme");
    }
    expect(run(t.taskId).status).toBe("queued"); // never terminated
    expect(run(t.taskId).events).toEqual([]); // never answered
    expect((await rowOf(reportIdFromTaskId(acme, t.taskId)!)).status).toBe("running");
  });

  it("a name built for another company is never accepted, even when the report id is real", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(reportIdFromTaskId({ orgId: "acme" }, reportRunId({ orgId: "zed" }, id))).toBeNull();
    expect(reportIdFromTaskId({ orgId: "acme" }, reportRunId({ orgId: "acme" }, id))).toBe(id);
    expect(reportIdFromTaskId({ orgId: "acme" }, `org_acme_report_${id}_extra`)).toBeNull();
  });

  it("another member of the same company can read a task but not answer it, and a member cannot cancel it", async () => {
    const starter = person("acme");
    const other = person("acme");
    const t = await startTask(starter, { year: 2026, months: 18 });
    await runSalesReport(run(t.taskId).params, asStep(Object.assign(new FakeStep(), { pendingEvent: null })), fakeDb).catch(() => {});
    expect((await getTask(t.taskId, other)).result?.status).toBeDefined();
    const answer = await rpc("tasks/update", { taskId: t.taskId, inputResponses: { confirm_size: { action: "accept", content: { confirm: true } } } }, other);
    expect(answer.error?.code).toBe(-32602);
    expect((await rpc("tasks/cancel", { taskId: t.taskId }, other)).error?.code).toBe(-32602);
    expect(run(t.taskId).events).toEqual([]);
  });
});

describe("cancellation", () => {
  it("terminates the Workflow run and marks the task cancelled", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx);
    expect((await rpc("tasks/cancel", { taskId: t.taskId }, ctx)).result).toEqual({});
    expect(run(t.taskId).status).toBe("terminated");
    expect(await rowOf(reportIdFromTaskId(ctx, t.taskId)!)).toMatchObject({ status: "cancelled", reason: "This report was cancelled." });
    expect((await getTask(t.taskId, ctx)).result).toMatchObject({ status: "cancelled" });
  });

  it("cancelling twice is fine, and a run that is already over is not touched", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx);
    await rpc("tasks/cancel", { taskId: t.taskId }, ctx);
    expect((await rpc("tasks/cancel", { taskId: t.taskId }, ctx)).result).toEqual({});

    const t2 = await startTask(ctx);
    const parked = new FakeStep();
    parked.pendingEvent = { type: "approval", payload: { approvedBy: ctx.userId } };
    members.set(`acme|${ctx.userId}`, "admin"); // may approve, so the run publishes
    await runSalesReport(run(t2.taskId).params, asStep(parked), fakeDb); // published: finished
    await rpc("tasks/cancel", { taskId: t2.taskId }, ctx);
    expect(run(t2.taskId).status).toBe("queued"); // finished means finished
    expect((await getTask(t2.taskId, ctx)).result?.status).toBe("completed");
  });

  it("an admin of the company may cancel a member's task", async () => {
    const starter = person("acme");
    const boss = person("acme", "admin");
    const t = await startTask(starter);
    expect((await rpc("tasks/cancel", { taskId: t.taskId }, boss)).result).toEqual({});
    expect(run(t.taskId).status).toBe("terminated");
  });

  it("a cancelled report is not brought back by a step that was already running", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx);
    await rpc("tasks/cancel", { taskId: t.taskId }, ctx);
    const step = new FakeStep();
    await runSalesReport(run(t.taskId).params, asStep(step), fakeDb); // a late step: its updates only touch 'running' rows
    expect((await rowOf(reportIdFromTaskId(ctx, t.taskId)!)).status).toBe("cancelled");
  });
});

describe("input_required: a report over a year asks first", () => {
  // Runs the Workflow up to the question, answers it through tasks/update like a client, and lets the run continue.
  async function runWithAnswer(ctx: TenantContext, taskId: string, answer: unknown, answerer: TenantContext = ctx, before?: () => void) {
    const step = new FakeStep();
    let asked: Record<string, any> | undefined;
    let parked: Record<string, any> | undefined;
    step.beforeEvent = async (type) => {
      if (type === "approval") parked = await rowOf(reportIdFromTaskId(ctx, taskId)!); // the numbers are saved and the run waits for an admin
      if (type !== CONFIRM_EVENT) return;
      asked = (await getTask(taskId, ctx)).result;
      before?.();
      await rpc("tasks/update", { taskId, inputResponses: { confirm_size: answer } }, answerer);
      step.pendingEvent = run(taskId).events.at(-1) ?? null;
    };
    const outcome = await runSalesReport(run(taskId).params, asStep(step), fakeDb);
    return { step, asked, outcome, parked };
  }
  const yes = { action: "accept", content: { confirm: true } };

  it("moves to input_required with a form that states the size, and nothing is read until the answer", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx, { year: 2026, months: 18 });
    expect(run(t.taskId).params.months).toBe(18);
    const { asked, step, outcome } = await runWithAnswer(ctx, t.taskId, yes);
    expect(asked).toMatchObject({ status: "input_required", pollIntervalMs: expect.any(Number) });
    const q = asked!.inputRequests.confirm_size;
    expect(q).toMatchObject({ method: "elicitation/create", params: { mode: "form", requestedSchema: { required: ["confirm"] } } });
    expect(q.params.message).toContain("18 months");
    expect(q.params.message).toContain("2 orders"); // acme has 2 orders in Jul 2025 to Dec 2026
    // The run did not read a page before it was told to go on.
    expect(step.executed.indexOf("ask to confirm size")).toBeLessThan(step.executed.findIndex((n) => n.startsWith("read page")));
    expect(outcome).toBe("expired"); // nobody approves in this test, so the run ends at the approval wait
  });

  it("the answer comes from the verified token, and an accepted report covers all 18 months", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx, { year: 2026, months: 18 });
    const { parked: row } = await runWithAnswer(ctx, t.taskId, yes);
    expect(run(t.taskId).events).toEqual([{ type: CONFIRM_EVENT, payload: { answeredBy: ctx.userId, accept: true } }]);
    expect(row).toMatchObject({ status: "awaiting_approval", orders_total: 2 });
    const s = row!.summary as ReturnType<typeof mergePartials>;
    expect(s).toMatchObject({ year: 2026, months: 18, orders: 2, revenue: 70 });
    expect(s.byMonth).toHaveLength(18);
    expect(s.byMonth[0]!.month).toBe("2025-07");
    expect(s.byMonth.at(-1)!.month).toBe("2026-12");
  });

  it("declining cancels the task and reads nothing", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx, { year: 2026, months: 18 });
    const { step } = await runWithAnswer(ctx, t.taskId, { action: "accept", content: { confirm: false } });
    expect(step.executed.some((n) => n.startsWith("read page"))).toBe(false);
    expect((await getTask(t.taskId, ctx)).result).toMatchObject({ status: "cancelled" });
  });

  it("authority at run time: the user is removed while the task waits, so the task is cancelled (refused) and nothing is read", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx, { year: 2026, months: 18 });
    const { step, outcome } = await runWithAnswer(ctx, t.taskId, yes, ctx, () => members.delete(`acme|${ctx.userId}`));
    // The tasks/update itself would now be refused by sign-in; the run is given the event as if it had arrived earlier.
    expect(outcome).toBeDefined();
    const row = await rowOf(reportIdFromTaskId(ctx, t.taskId)!);
    expect(row.status).not.toBe("awaiting_approval");
    expect(step.executed.some((n) => n.startsWith("read page"))).toBe(false);
  });

  it("the run itself refuses a yes from anybody but the starter, and a yes after the starter lost membership", async () => {
    for (const scenario of ["stranger", "removed"] as const) {
      const ctx = person("acme");
      const t = await startTask(ctx, { year: 2026, months: 18 });
      const step = new FakeStep();
      step.beforeEvent = (type) => {
        if (type !== CONFIRM_EVENT) return;
        if (scenario === "removed") members.delete(`acme|${ctx.userId}`);
        step.pendingEvent = { type: CONFIRM_EVENT, payload: { answeredBy: scenario === "stranger" ? "someone-else" : ctx.userId, accept: true } };
      };
      expect(await runSalesReport(run(t.taskId).params, asStep(step), fakeDb)).toBe("refused");
      const row = await rowOf(reportIdFromTaskId(ctx, t.taskId)!);
      expect(row).toMatchObject({ status: "refused", reason: "The person who started this report is no longer a member of the company." });
      expect(step.executed.some((n) => n.startsWith("read page"))).toBe(false);
      expect((await getTask(t.taskId, ctx)).result).toMatchObject({ status: "failed" });
    }
  });

  it("no answer within the hour: the task fails with a clear reason", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx, { year: 2026, months: 18 });
    expect(await runSalesReport(run(t.taskId).params, asStep(new FakeStep()), fakeDb)).toBe("expired");
    expect((await getTask(t.taskId, ctx)).result).toMatchObject({ status: "failed", error: { message: expect.stringContaining("Nobody confirmed") } });
  });

  it("an invalid answer is refused, and unknown keys are ignored", async () => {
    const ctx = person("acme");
    const t = await startTask(ctx, { year: 2026, months: 18 });
    const step = new FakeStep();
    const seen: unknown[] = [];
    step.beforeEvent = async (type) => {
      if (type !== CONFIRM_EVENT) return;
      seen.push((await rpc("tasks/update", { taskId: t.taskId, inputResponses: { confirm_size: { action: "maybe" } } }, ctx)).error?.code);
      seen.push((await rpc("tasks/update", { taskId: t.taskId, inputResponses: { something_else: {} } }, ctx)).result);
    };
    await runSalesReport(run(t.taskId).params, asStep(step), fakeDb);
    expect(seen).toEqual([-32602, {}]);
    expect(run(t.taskId).events).toEqual([]);
  });
});

describe("pure pieces", () => {
  it("periodBounds: the months that end on 31 December", () => {
    expect(periodBounds(2026)).toEqual(["2026-01-01", "2027-01-01"]);
    expect(periodBounds(2026, 18)).toEqual(["2025-07-01", "2027-01-01"]);
    expect(periodBounds(2026, 36)).toEqual(["2024-01-01", "2027-01-01"]);
    expect(periodBounds(2026, 1)).toEqual(["2026-12-01", "2027-01-01"]);
  });

  it("mergePartials lists every month of the period, even empty ones", () => {
    const s = mergePartials(2026, [], 18);
    expect(s.byMonth).toHaveLength(18);
    expect(s.months).toBe(18);
    expect(mergePartials(2026, []).months).toBeUndefined();
  });

  it("taskFromView maps every report state to a task status", () => {
    const base = { reportId: "r", year: 2026, months: 12, ordersTotal: 0, stage: "", pagesDone: 0, pagesTotal: 0, startedByYou: true, approvedByYou: false, reason: "why", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", engine: null, summary: null } as const;
    const status = (state: string) => taskFromView({ ...base, state } as never, "t").status;
    expect(["running", "needs_confirmation", "waiting_for_approval", "published", "refused", "failed", "expired", "cancelled"].map(status)).toEqual(
      ["working", "input_required", "completed", "completed", "failed", "failed", "failed", "cancelled"],
    );
  });

  it("startReport still works the step 13 way (12 months)", async () => {
    const ctx = person("acme");
    const r = (await startReport(ctx, 2026, workflow as never)) as { reportId: string; months: number };
    expect(r.months).toBe(12);
  });
});

// ---- step 20: the plan check also runs on the task path (it is answered before the tool guard sees it) ---------------
describe("the plan check on the task path", () => {
  const setBilling = (v: "true" | "false") => ((env as { BILLING_ENFORCED: string }).BILLING_ENFORCED = v);
  const withPlan = (ctx: TenantContext, plan: "free" | "pro" | "team"): TenantContext => ({ ...ctx, plan });
  const usageOf = async (ctx: TenantContext) => (await import("../src/user-state")).companyStub(ctx).usageThisMonth((await import("../src/billing")).usagePeriod());
  beforeEach(() => setBilling("true"));
  afterEach(() => setBilling("false"));

  it("a Free company cannot start a report task, and nothing is started or charged", async () => {
    const ctx = withPlan(person("acme"), "free");
    const r = await startTask(ctx);
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Free plan does not include sales reports/);
    expect(workflow._runs().size).toBe(0);
    expect(await usageOf(ctx)).toBe(0);
  });

  it("a Pro company cannot start a year-long task (it must be confirmed, and a task cannot ask): sent to start_sales_report, nothing charged", async () => {
    const ctx = withPlan(person("acme"), "pro");
    const r = await startTask(ctx);
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Use start_sales_report/);
    expect(workflow._runs().size).toBe(0);
    expect(await usageOf(ctx)).toBe(0);
  });

  it("a Team company starts the task and the 70 uses are taken from ITS counter only", async () => {
    const ctx = withPlan(person("acme"), "team");
    const other = withPlan(person("zed"), "team");
    const t = await startTask(ctx);
    expect(t.resultType).toBe("task");
    expect(await usageOf(ctx)).toBe(70);
    expect(await usageOf(other)).toBe(0);
  });

  it("a task that could not be started (the Workflow is down) is handed back", async () => {
    const ctx = withPlan(person("acme"), "team");
    const before = await usageOf(ctx);
    (workflow as unknown as { failNext: boolean }).failNext = true;
    const r = await rpc("tools/call", { name: "generate_sales_report", arguments: { year: 2026 } }, ctx);
    expect(r.result?.resultType).not.toBe("task");
    expect(await usageOf(ctx)).toBe(before);
  });
});
