// Step 13: the year-end report Workflow, on a real Postgres (PGlite) with a fake D1 and a fake Workflow step.
// Only `pg`, D1, the Workflow engine and the Workflow binding are replaced. forTenant, the SQL, the row-level
// security policies and runSalesReport / the three tools are the real ones.
//
// The fake step does what Cloudflare's does, as far as these tests need: a finished step returns its saved
// result instead of running again (so a second run on the same FakeStep is a "replay after a crash"), a failing
// step is tried again, and waitForEvent hands over an event the test sent (or times out).
import { autoConfirm } from "./confirm-helper";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pg = vi.hoisted(() => ({ db: null as unknown as import("@electric-sql/pglite").PGlite, role: "stockroom_app" }));
vi.mock("pg", () => ({
  Client: class {
    async connect() { await pg.db.exec(`SET ROLE ${pg.role}`); }
    query(text: string, params: unknown[] = []) { return pg.db.query(text, params); }
    async end() { await pg.db.exec("RESET ROLE"); }
  },
}));
import { env } from "cloudflare:workers";
import { APPROVAL_EVENT, type ReportParams, type ReportStep, approveReport, mergePartials, reportStatus, runSalesReport, startReport } from "../src/reports";
import { handler } from "../src/mcp";
import { type TenantContext, runAs } from "../src/tenant";
import { reportRunId } from "../src/tenant-names";

const workflow = env.REPORT_WORKFLOW as unknown as { failNext: boolean; _runs(): Map<string, { params: ReportParams; events: { type: string; payload: unknown }[]; status: string }>; _reset(): void };
const admin = async (sql: string, params: unknown[] = []) => (await pg.db.query<Record<string, unknown>>(sql, params)).rows;
const ctxOf = (orgId: string, userId = `user-${orgId}`, role: "admin" | "member" = "member"): TenantContext => ({ orgId, userId, role, tier: "shared", dbBinding: null });

// ---- a fake D1: who is a member of which company (and with what role) --------------------------
const members = new Map<string, string>(); // "orgId|userId" -> role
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

// ---- a fake Workflow step ----------------------------------------------------------------------
class FakeStep {
  cache = new Map<string, unknown>();
  executed: string[] = []; // names of steps whose code really ran, in order (a cached step is not listed)
  failBefore = new Map<string, number>(); // throw before the step's code runs, n times
  failAfter = new Map<string, number>(); // run the step's code, then throw as if the answer was lost, n times
  pendingEvent: { type: string; payload: unknown } | null = null;
  timeout = false;
  beforeEvent: (() => void | Promise<void>) | null = null; // what happens in the world while the run is parked

  async do(name: string, a: unknown, b?: unknown): Promise<unknown> {
    const fn = (typeof a === "function" ? a : b) as () => Promise<unknown>;
    const config = (typeof a === "function" ? {} : a) as { retries?: { limit: number } };
    if (this.cache.has(name)) return structuredClone(this.cache.get(name));
    const limit = config.retries?.limit ?? 5;
    for (let attempt = 0; ; attempt++) {
      try {
        const early = this.failBefore.get(name) ?? 0;
        if (early > 0) { this.failBefore.set(name, early - 1); throw new Error("Neon is down (before)"); }
        this.executed.push(name);
        const out = await fn();
        const late = this.failAfter.get(name) ?? 0;
        if (late > 0) { this.failAfter.set(name, late - 1); throw new Error("answer lost (after the step wrote)"); }
        this.cache.set(name, structuredClone(out));
        return out;
      } catch (error) {
        if (attempt >= limit) throw error;
      }
    }
  }

  async waitForEvent(name: string, options: { type: string }): Promise<unknown> {
    if (this.cache.has(name)) return this.cache.get(name);
    await this.beforeEvent?.();
    if (this.timeout || !this.pendingEvent || this.pendingEvent.type !== options.type) throw new Error("waitForEvent timed out");
    const event = { payload: this.pendingEvent.payload, type: options.type, timestamp: new Date() };
    this.cache.set(name, event);
    return event;
  }
}
const asStep = (s: FakeStep) => s as unknown as ReportStep;

// ---- data: acme has 7 orders in 2026 and 1 in 2025, zed has 3 in 2026 ---------------------------
async function order(org: string, no: string, email: string, date: string, lines: [string, number][]) {
  await admin("INSERT INTO orders (org_id, order_no, customer_id, order_date) SELECT $1, $2, customer_id, $4::date FROM customers WHERE org_id = $1 AND email = $3", [org, no, email, date]);
  for (const [product, qty] of lines) {
    await admin(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, $4, p.list_price FROM orders o, products p WHERE o.org_id = $1 AND o.order_no = $2 AND p.org_id = $1 AND p.name = $3`, [org, no, product, qty]);
  }
}

beforeAll(async () => {
  pg.db = new PGlite({ extensions: { vector } });
  for (const file of readdirSync("db/migrations").sort()) await pg.db.exec(readFileSync(`db/migrations/${file}`, "utf8"));
  await pg.db.exec("CREATE ROLE rls_skipped BYPASSRLS; GRANT stockroom_app TO rls_skipped;");
  for (const [org, widget, gadget] of [["acme", 10, 2.5], ["zed", 99, 77]] as const) {
    await admin("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, 'Lahore'), ($1, $4, $5, 'Karachi')", [org, `Ana ${org}`, `ana@${org}.test`, `Bob ${org}`, `bob@${org}.test`]);
    await admin("INSERT INTO categories (org_id, name) VALUES ($1, 'Tools')", [org]);
    await admin("INSERT INTO products (org_id, category_id, name, list_price) SELECT $1, category_id, 'Widget', $2 FROM categories WHERE org_id = $1", [org, widget]);
    await admin("INSERT INTO products (org_id, category_id, name, list_price) SELECT $1, category_id, 'Gadget', $2 FROM categories WHERE org_id = $1", [org, gadget]);
  }
  await order("acme", "A1", "ana@acme.test", "2026-01-10", [["Widget", 2], ["Gadget", 4]]); // 30.00, 6 units
  await order("acme", "A2", "bob@acme.test", "2026-01-20", [["Widget", 1]]); // 10.00
  await order("acme", "A3", "ana@acme.test", "2026-02-05", [["Gadget", 2]]); // 5.00
  await order("acme", "A4", "bob@acme.test", "2026-03-15", [["Widget", 3]]); // 30.00
  await order("acme", "A5", "ana@acme.test", "2026-03-16", [["Widget", 1], ["Gadget", 1]]); // 12.50
  await order("acme", "A6", "bob@acme.test", "2026-12-31", [["Gadget", 10]]); // 25.00 (last day: inside the year)
  await order("acme", "A7", "ana@acme.test", "2026-07-04", [["Widget", 5]]); // 50.00
  await order("acme", "A8", "ana@acme.test", "2025-12-31", [["Widget", 100]]); // 1000.00, the year before: left out
  await order("zed", "Z1", "ana@zed.test", "2026-01-10", [["Widget", 7]]);
  await order("zed", "Z2", "bob@zed.test", "2026-02-10", [["Gadget", 7]]);
  await order("zed", "Z3", "bob@zed.test", "2026-03-10", [["Widget", 7]]);
}, 60_000);

beforeEach(() => {
  pg.role = "stockroom_app";
  workflow._reset();
  members.clear();
  members.set("acme|user-acme", "member");
  members.set("acme|admin-acme", "admin");
  members.set("zed|user-zed", "member");
  members.set("zed|admin-zed", "admin");
});

// Starts a report the way the tool does, and returns what Cloudflare would have been given.
async function begin(org = "acme", year = 2026, userId = `user-${org}`) {
  const { reportId } = (await startReport(ctxOf(org, userId), year, workflow as never)) as { reportId: string };
  const run = [...workflow._runs().values()].at(-1)!;
  return { reportId, params: run.params as unknown };
}
const rowOf = async (reportId: string) => (await admin("SELECT * FROM reports WHERE report_id = $1::uuid", [reportId]))[0]!;
const SMALL = { pageSize: 3 }; // 7 orders -> 3 pages

// The summary the 2026 acme data must give. Worked out by hand from the orders above.
const ACME_2026 = {
  orders: 7, units: 29, revenue: 162.5,
  jan: { orders: 2, units: 7, revenue: 40 },
  mar: { orders: 2, units: 5, revenue: 42.5 },
  topProducts: [{ name: "Widget", units: 12, revenue: 120 }, { name: "Gadget", units: 17, revenue: 42.5 }],
  topCustomers: [{ name: "Ana acme", orders: 4, revenue: 97.5 }, { name: "Bob acme", orders: 3, revenue: 65 }],
};

describe("the run, start to publish", () => {
  it("reads the orders in pages, saves the numbers, waits, and publishes after an admin approves", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } };
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("published");

    expect(step.executed).toEqual(["check starter", "plan", "read page 1 of 3", "read page 2 of 3", "read page 3 of 3", "save report", "publish"]);
    const row = await rowOf(reportId);
    expect(row).toMatchObject({ status: "published", stage: "published", approved_by: "admin-acme", pages_total: 3, pages_done: 3 });
    expect(row.published_at).not.toBeNull();
    const s = row.summary as ReturnType<typeof mergePartials>;
    expect(s).toMatchObject({ year: 2026, orders: ACME_2026.orders, units: ACME_2026.units, revenue: ACME_2026.revenue });
    expect(s.byMonth).toHaveLength(12);
    expect(s.byMonth[0]).toEqual({ month: "2026-01", ...ACME_2026.jan });
    expect(s.byMonth[2]).toEqual({ month: "2026-03", ...ACME_2026.mar });
    expect(s.byMonth[11]).toEqual({ month: "2026-12", orders: 1, units: 10, revenue: 25 });
    expect(s.topProducts).toEqual(ACME_2026.topProducts.sort((a, b) => b.revenue - a.revenue));
    expect(s.topCustomers).toEqual(ACME_2026.topCustomers);
    // Another company's orders and last year's order are in none of it.
    expect(JSON.stringify(s)).not.toContain("zed");
    expect(s.byMonth.reduce((n, m) => n + m.revenue, 0)).toBe(s.revenue);
  });

  it("gives the same numbers whatever the page size", async () => {
    const results: unknown[] = [];
    for (const pageSize of [1, 2, 7, 500]) {
      const { reportId, params } = await begin();
      const step = new FakeStep();
      step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } };
      await runSalesReport(params, asStep(step), fakeDb, { pageSize });
      results.push((await rowOf(reportId)).summary);
    }
    for (const r of results) expect(r).toEqual(results[0]);
  });

  it("a year with no orders still gives a report: twelve empty months", async () => {
    const { reportId, params } = await begin("acme", 2020);
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } };
    expect(await runSalesReport(params, asStep(step), fakeDb)).toBe("published");
    const s = (await rowOf(reportId)).summary as ReturnType<typeof mergePartials>;
    expect(s).toMatchObject({ orders: 0, units: 0, revenue: 0, topProducts: [], topCustomers: [] });
    expect(s.byMonth).toHaveLength(12);
  });

  it("counts only the company named by the run, never another company's orders", async () => {
    const { reportId, params } = await begin("zed");
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-zed" } };
    await runSalesReport(params, asStep(step), fakeDb, SMALL);
    expect((await rowOf(reportId)).summary).toMatchObject({ orders: 3, units: 21, revenue: 7 * 99 * 2 + 7 * 77 });
  });
});

describe("a crash, a replay and a failing step", () => {
  it("a run that starts again on the same saved steps runs none of them again", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } };
    await runSalesReport(params, asStep(step), fakeDb, SMALL);
    const done = step.executed.length;
    const before = await rowOf(reportId);
    // The engine replays the function from the top after a crash or a deploy: every step is already saved.
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("published");
    expect(step.executed).toHaveLength(done);
    expect(await rowOf(reportId)).toEqual(before);
  });

  it("a page that fails twice is tried again and the totals are not counted twice", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } };
    step.failBefore.set("read page 2 of 3", 2);
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("published");
    expect(step.executed.filter((n) => n === "read page 2 of 3")).toHaveLength(1); // the two failures never ran
    expect((await rowOf(reportId)).summary).toMatchObject({ orders: 7, revenue: 162.5 });
  });

  it("steps that wrote and then lost their answer run twice and change nothing the second time", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } };
    for (const name of ["plan", "read page 1 of 3", "save report", "publish"]) step.failAfter.set(name, 1);
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("published");
    for (const name of ["plan", "read page 1 of 3", "save report", "publish"]) expect(step.executed.filter((n) => n === name), name).toHaveLength(2);
    expect(await rowOf(reportId)).toMatchObject({ status: "published", pages_done: 3 });
    expect((await rowOf(reportId)).summary).toMatchObject({ orders: 7, units: 29, revenue: 162.5 });
  });

  it("a step that keeps failing ends the run as an error, and the report row says failed", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.failBefore.set("read page 1 of 3", 99);
    await expect(runSalesReport(params, asStep(step), fakeDb, SMALL)).rejects.toThrow("Neon is down");
    expect(await rowOf(reportId)).toMatchObject({ status: "failed", reason: "The report could not be completed. Start it again." });
  });
});

describe("authority at run time", () => {
  it("the approver loses the admin role while the run waits: the report is refused, not published", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } };
    step.beforeEvent = () => { members.set("acme|admin-acme", "member"); }; // demoted after the numbers were saved
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("refused");
    const row = await rowOf(reportId);
    expect(row).toMatchObject({ status: "refused", reason: "The person who approved this report is no longer an admin of the company.", approved_by: null });
    expect(row.published_at).toBeNull();
  });

  it("the approver is removed from the company while the run waits: refused", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } };
    step.beforeEvent = () => { members.delete("acme|admin-acme"); };
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("refused");
    expect((await rowOf(reportId)).published_at).toBeNull();
  });

  it("the person who started the report leaves while it waits: refused", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } };
    step.beforeEvent = () => { members.delete("acme|user-acme"); };
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("refused");
    expect(await rowOf(reportId)).toMatchObject({ status: "refused", reason: "The person who started this report is no longer a member of the company." });
  });

  it("an approval event that names someone who was never an admin is refused (the event is a request, not proof)", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "user-acme" } }; // a plain member
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("refused");
    expect((await rowOf(reportId)).status).toBe("refused");
  });

  it("an admin of ANOTHER company cannot approve, even with a valid-looking event", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-zed" } };
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("refused");
    expect((await rowOf(reportId)).status).toBe("refused");
  });

  it("a starter who has already left when the run begins: refused before a single order is read", async () => {
    const { reportId, params } = await begin();
    members.delete("acme|user-acme");
    const step = new FakeStep();
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("refused");
    expect(step.executed).toEqual(["check starter", "refuse at start"]);
    expect(await rowOf(reportId)).toMatchObject({ status: "refused", summary: null });
  });

  it("nobody approves in time: the report is marked expired", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    step.timeout = true;
    expect(await runSalesReport(params, asStep(step), fakeDb, SMALL)).toBe("expired");
    expect(await rowOf(reportId)).toMatchObject({ status: "expired", stage: "expired" });
  });

  it("a year with more orders than one report may hold fails with a clear reason and reads nothing", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep();
    expect(await runSalesReport(params, asStep(step), fakeDb, { pageSize: 3, maxOrders: 5 })).toBe("failed");
    expect(step.executed).toEqual(["check starter", "plan"]);
    expect(await rowOf(reportId)).toMatchObject({ status: "failed", reason: expect.stringContaining("more than") });
  });

  it("a run whose params name another company's report changes nothing of that company's", async () => {
    const acme = await begin("acme");
    const zed = await begin("zed");
    // The run claims to be company zed (a zed member) but names acme's report.
    const forged = { ...(zed.params as ReportParams), reportId: acme.reportId };
    const step = new FakeStep();
    step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-zed" } };
    await runSalesReport(forged, asStep(step), fakeDb, SMALL);
    expect(await rowOf(acme.reportId)).toMatchObject({ status: "running", summary: null, approved_by: null });
  });

  it("params that are not the right shape are dropped without running a step", async () => {
    const step = new FakeStep();
    expect(await runSalesReport({ envelope: { orgId: "acme" }, reportId: "nope", year: 1 }, asStep(step), fakeDb)).toBe("dropped");
    expect(await runSalesReport(null, asStep(step), fakeDb)).toBe("dropped");
    expect(step.executed).toEqual([]);
  });
});

describe("mergePartials", () => {
  it("adds pages in any order and keeps only the top ten", () => {
    const g = (key: string, cents: number) => ({ key, label: `P${key}`, orders: 1, units: 1, cents });
    const a = { lastId: 1, orders: 1, months: [{ key: "2026-05", label: "2026-05", orders: 1, units: 1, cents: 150 }], products: Array.from({ length: 8 }, (_, n) => g(String(n), 100 + n)), customers: [] };
    const b = { lastId: 2, orders: 1, months: [{ key: "2026-05", label: "2026-05", orders: 1, units: 1, cents: 50 }], products: Array.from({ length: 8 }, (_, n) => g(String(n + 5), 10)), customers: [] };
    const forward = mergePartials(2026, [a, b]);
    expect(mergePartials(2026, [b, a])).toEqual(forward);
    expect(forward.byMonth[4]).toEqual({ month: "2026-05", orders: 2, units: 2, revenue: 2 });
    expect(forward.topProducts).toHaveLength(10);
    expect(forward.revenue).toBe(2);
  });
});

describe("the run's name", () => {
  it("starts with the company, ends with the report id, and two companies never collide", () => {
    const id = "00000000-0000-4000-8000-0000000000aa";
    expect(reportRunId({ orgId: "acme" }, id)).toBe(`org_acme_report_${id}`);
    expect(reportRunId({ orgId: "acme" }, id)).not.toBe(reportRunId({ orgId: "zed" }, id));
    expect(reportRunId({ orgId: "a_b" }, id)).not.toBe(reportRunId({ orgId: "a" }, id));
    expect(() => reportRunId({ orgId: "acme" }, "not-a-uuid")).toThrow();
    expect(() => reportRunId({ orgId: "ac:me" }, id)).toThrow();
    expect(reportRunId({ orgId: "x".repeat(32) }, id).length).toBeLessThanOrEqual(100); // Cloudflare's limit for a run name
  });
});

describe("starting, checking and approving", () => {
  it("startReport saves the row first, names the run after the company, and puts the envelope in its params", async () => {
    const { reportId, params } = await begin("acme", 2026, "user-acme");
    expect(await rowOf(reportId)).toMatchObject({ org_id: "acme", started_by: "user-acme", report_year: 2026, status: "running" });
    const [[name, run]] = [...workflow._runs().entries()];
    expect(name).toBe(`org_acme_report_${reportId}`);
    expect(params).toEqual({ envelope: { orgId: "acme", userId: "user-acme", requestId: expect.any(String) }, reportId, year: 2026, months: 12 });
    expect(run.events).toEqual([]);
  });

  it("a Workflow that cannot be created marks the report failed and says so", async () => {
    workflow.failNext = true;
    await expect(startReport(ctxOf("acme"), 2026, workflow as never)).rejects.toThrow("workflows are down");
    const [row] = await admin("SELECT status FROM reports WHERE org_id = 'acme' ORDER BY created_at DESC, report_id LIMIT 1");
    expect(row!.status).toBe("failed");
  });

  it("refuses a year that has not started", async () => {
    expect(await startReport(ctxOf("acme"), new Date().getUTCFullYear() + 1, workflow as never)).toEqual({ problem: expect.stringContaining("not started") });
    expect(workflow._runs().size).toBe(0);
  });

  it("only an admin can approve; a member gets an error and nothing is sent", async () => {
    const { reportId } = await begin();
    await admin("UPDATE reports SET status = 'awaiting_approval' WHERE report_id = $1::uuid", [reportId]);
    expect(await approveReport(ctxOf("acme", "user-acme", "member"), reportId, workflow as never)).toEqual({ problem: expect.stringContaining("admin") });
    expect([...workflow._runs().values()].flatMap((r) => r.events)).toEqual([]);
    expect(await approveReport(ctxOf("acme", "admin-acme", "admin"), reportId, workflow as never)).toEqual({ sent: true });
    expect([...workflow._runs().values()].flatMap((r) => r.events)).toEqual([{ type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } }]);
  });

  it("a report that is not waiting cannot be approved, and the answer says why", async () => {
    const { reportId } = await begin();
    const admin1 = ctxOf("acme", "admin-acme", "admin");
    expect(await approveReport(admin1, reportId, workflow as never)).toEqual({ problem: expect.stringContaining("still being built") });
    await admin("UPDATE reports SET status = 'published' WHERE report_id = $1::uuid", [reportId]);
    expect(await approveReport(admin1, reportId, workflow as never)).toEqual({ problem: expect.stringContaining("already published") });
    expect([...workflow._runs().values()].flatMap((r) => r.events)).toEqual([]);
  });

  it("status shows the Workflow's own word only for one report, and a run that errored out shows as failed", async () => {
    const { reportId } = await begin();
    const ctx = ctxOf("acme");
    expect((await reportStatus(ctx, undefined, workflow as never))[0]).toMatchObject({ engine: null, summary: null });
    expect((await reportStatus(ctx, reportId, workflow as never))[0]).toMatchObject({ state: "running", engine: "queued" });
    workflow._runs().get(`org_acme_report_${reportId}`)!.status = "errored";
    expect((await reportStatus(ctx, reportId, workflow as never))[0]).toMatchObject({ state: "failed", engine: "errored", reason: expect.stringContaining("retries ran out") });
  });

  it("status says startedByYou and approvedByYou, and never shows anyone's user id", async () => {
    const { reportId } = await begin("acme", 2026, "user-acme");
    await admin("UPDATE reports SET status = 'published', approved_by = 'admin-acme' WHERE report_id = $1::uuid", [reportId]);
    const mine = (await reportStatus(ctxOf("acme", "user-acme"), reportId, workflow as never))[0]!;
    expect(mine).toMatchObject({ startedByYou: true, approvedByYou: false });
    const theirs = (await reportStatus(ctxOf("acme", "admin-acme", "admin"), reportId, workflow as never))[0]!;
    expect(theirs).toMatchObject({ startedByYou: false, approvedByYou: true });
    expect(JSON.stringify([mine, theirs])).not.toMatch(/user-acme|admin-acme/);
  });
});

describe("the tools", () => {
  let id = 1;
  async function callOnce(name: string, args: Record<string, unknown>, ctx: TenantContext) {
    const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" } };
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": name },
      body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { _meta, name, arguments: args } }),
    });
    const exec = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
    const res = await runAs(ctx, () => handler(request, {} as Env, exec));
    return ((await res.json()) as { result: Record<string, any> }).result;
  }
  // Step 16: approve_report asks for a confirmation first; this answers it like a user would.
  const call = (name: string, args: Record<string, unknown>, ctx: TenantContext) => autoConfirm((n, a, w: TenantContext) => callOnce(n, a, w) as Promise<any>, name, args, ctx) as Promise<Record<string, any>>;
  // A fresh user name: the rate limit counts per user, and other tests already used the default ones.
  const fresh = (org: string, role: "admin" | "member") => {
    const ctx = ctxOf(org, `tool-user-${Math.random().toString(36).slice(2)}`, role);
    members.set(`${org}|${ctx.userId}`, role);
    return ctx;
  };

  it("start_sales_report answers at once with an id and takes no company or user from input", async () => {
    const ctx = fresh("acme", "member");
    const r = await call("start_sales_report", { year: 2026, org_id: "zed", user_id: "user-zed" }, ctx);
    expect(r.isError, r.content?.[0]?.text).toBeUndefined();
    const { reportId } = r.structuredContent;
    expect(await rowOf(reportId)).toMatchObject({ org_id: "acme", started_by: ctx.userId });
    const run = workflow._runs().get(`org_acme_report_${reportId}`)!;
    expect(run.params).toMatchObject({ envelope: { orgId: "acme", userId: ctx.userId }, reportId, year: 2026 });
  });

  it("approve_report: a member is refused, an admin sends the event, and the event names the admin from the token", async () => {
    const starter = fresh("acme", "member");
    const { reportId } = (await call("start_sales_report", { year: 2026 }, starter)).structuredContent;
    await admin("UPDATE reports SET status = 'awaiting_approval' WHERE report_id = $1::uuid", [reportId]);
    const refused = await call("approve_report", { report_id: reportId }, starter);
    expect(refused.isError).toBe(true);
    const boss = fresh("acme", "admin");
    const ok = await call("approve_report", { report_id: reportId, approvedBy: "someone-else" }, boss);
    expect(ok.isError, ok.content?.[0]?.text).toBeUndefined();
    expect(workflow._runs().get(`org_acme_report_${reportId}`)!.events).toEqual([{ type: APPROVAL_EVENT, payload: { approvedBy: boss.userId } }]);
  });

  it("get_report_status shows the numbers once they exist, and says they are not published yet", async () => {
    const ctx = fresh("acme", "member");
    const { reportId, params } = await begin("acme", 2026, ctx.userId);
    const step = new FakeStep();
    step.timeout = true; // stop at the wait: numbers saved, nobody approved yet
    step.beforeEvent = async () => {
      const r = await call("get_report_status", { report_id: reportId }, ctx);
      expect(r.structuredContent.reports[0]).toMatchObject({ state: "waiting_for_approval", pagesDone: 3, pagesTotal: 3 });
      expect(r.structuredContent.reports[0].summary).toMatchObject({ orders: 7, revenue: 162.5 });
      expect(r.content[0].text).toContain("NOT PUBLISHED YET");
      expect(r.content[0].text).toContain("162.50");
      const list = await call("get_report_status", {}, ctx);
      expect(list.structuredContent.reports.every((x: { summary: unknown }) => x.summary === null)).toBe(true);
    };
    await runSalesReport(params, asStep(step), fakeDb, SMALL);
  });

  it("reports the database being down in a short, safe sentence", async () => {
    const ctx = fresh("acme", "member");
    const real = pg.db.query.bind(pg.db);
    (pg.db as unknown as { query: unknown }).query = async () => { throw Object.assign(new Error('Key (email)=(ana@acme.test) already exists'), { code: "23505" }); };
    try {
      const r = await call("start_sales_report", { year: 2026 }, ctx);
      expect(r.isError).toBe(true);
      expect(r.content[0].text).not.toContain("ana@acme.test");
    } finally {
      (pg.db as unknown as { query: unknown }).query = real;
    }
  });
});
