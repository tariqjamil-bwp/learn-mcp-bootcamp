// Step 20: a cancellation while work is queued. The plan is read from D1 again at each run-time check, so an import
// message waiting in the queue, or a report waiting for its approval, stops instead of finishing on a plan the company
// no longer has. Real Postgres (PGlite) for the business data; a fake D1 for membership and the plan.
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
import { type ImportMessage, processImportMessage, startImport } from "../src/imports";
import { APPROVAL_EVENT, type ReportStep, runSalesReport, startReport } from "../src/reports";
import { type TenantContext } from "../src/tenant";

const queue = env.ORDER_IMPORTS as unknown as { _sent(): { body: ImportMessage }[]; _reset(): void };
const workflow = env.REPORT_WORKFLOW as unknown as { _runs(): Map<string, { params: unknown }>; _reset(): void };
const admin = async (sql: string, params: unknown[] = []) => (await pg.db.query<Record<string, unknown>>(sql, params)).rows;
const ctxOf = (orgId: string, userId = `user-${orgId}`, role: "admin" | "member" = "member"): TenantContext => ({ orgId, userId, role, tier: "shared", dbBinding: null });
const setBilling = (v: "true" | "false") => ((env as { BILLING_ENFORCED: string }).BILLING_ENFORCED = v);

// ---- a fake D1: membership and the company's plan (company_billing) -------------------------------------
const members = new Map<string, string>();
const plans = new Map<string, string>(); // orgId -> plan; no entry = no row = free
const fakeDb = {
  prepare(sql: string) {
    return {
      bind: (...args: unknown[]) => {
        const rows = () => {
          if (sql.includes('FROM "member"')) { const role = members.get(`${args[1]}|${args[0]}`); return role ? [{ role }] : []; }
          if (sql.includes('FROM "tenant"')) return [];
          if (sql.includes('FROM "company_billing"')) { const plan = plans.get(String(args[0])); return plan ? [{ plan }] : []; }
          throw new Error(`fake D1: unexpected SQL ${sql}`);
        };
        return { rows, first: async () => rows()[0] ?? null };
      },
    };
  },
  batch: async (statements: { rows(): unknown[] }[]) => statements.map((s) => ({ results: s.rows() })),
} as unknown as D1Database;

class FakeStep {
  cache = new Map<string, unknown>();
  executed: string[] = [];
  pendingEvent: { type: string; payload: unknown } | null = null;
  beforeEvent: (() => void | Promise<void>) | null = null; // what happens in the world while the run waits for approval
  async do(name: string, a: unknown, b?: unknown): Promise<unknown> {
    const fn = (typeof a === "function" ? a : b) as () => Promise<unknown>;
    if (this.cache.has(name)) return structuredClone(this.cache.get(name));
    this.executed.push(name);
    const out = await fn();
    this.cache.set(name, structuredClone(out));
    return out;
  }
  async waitForEvent(name: string, options: { type: string }): Promise<unknown> {
    await this.beforeEvent?.();
    if (!this.pendingEvent || this.pendingEvent.type !== options.type) throw new Error("waitForEvent timed out");
    return { payload: this.pendingEvent.payload, type: options.type, timestamp: new Date() };
  }
}
const asStep = (s: FakeStep) => s as unknown as ReportStep;

beforeAll(async () => {
  pg.db = new PGlite({ extensions: { vector } });
  for (const file of readdirSync("db/migrations").sort()) await pg.db.exec(readFileSync(`db/migrations/${file}`, "utf8"));
  await pg.db.exec("CREATE ROLE rls_skipped BYPASSRLS; GRANT stockroom_app TO rls_skipped;");
  for (const org of ["acme", "zed"]) {
    await admin("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Ana', $2, 'Lahore')", [org, `ana@${org}.test`]);
    await admin("INSERT INTO categories (org_id, name) VALUES ($1, 'Tools')", [org]);
    await admin("INSERT INTO products (org_id, category_id, name, list_price) SELECT $1, category_id, 'Widget', 10 FROM categories WHERE org_id = $1", [org]);
  }
}, 60_000);

beforeEach(() => {
  pg.role = "stockroom_app";
  queue._reset();
  workflow._reset();
  members.clear(); plans.clear();
  for (const org of ["acme", "zed"]) { members.set(`${org}|user-${org}`, "member"); members.set(`${org}|admin-${org}`, "admin"); plans.set(org, "pro"); }
  setBilling("true");
});
afterEach(() => setBilling("false"));

const orders = async (org: string) => (await admin("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [org]))[0]!.n as number;
const HEADER = "customer_email,product,quantity,order_date\n";
async function queuedImport(org: string) {
  const r = await startImport(ctxOf(org), `${HEADER}ana@${org}.test,Widget,2,\nana@${org}.test,Widget,3,\n`, queue as never);
  if ("problem" in r) throw new Error(r.problem);
  return { importId: r.importId, message: queue._sent().at(-1)!.body };
}
const importRow = async (importId: string) => (await admin("SELECT status, reason FROM imports WHERE import_id = $1::uuid", [importId]))[0]!;

describe("a cancellation while an import waits in the queue", () => {
  it("on a paid plan the queued message runs and saves the orders", async () => {
    const { message } = await queuedImport("acme");
    expect(await processImportMessage(message, fakeDb)).toBe("processed");
    expect(await orders("acme")).toBe(2);
  });

  it("if the plan was cancelled before the message ran, nothing is written and the import says why", async () => {
    const { importId, message } = await queuedImport("acme");
    plans.delete("acme"); // Stripe's cancellation arrived: the company is on Free again
    const before = await orders("acme");
    expect(await processImportMessage(message, fakeDb)).toBe("refused");
    expect(await orders("acme")).toBe(before);
    expect(await importRow(importId)).toMatchObject({ status: "refused" });
    expect((await importRow(importId)).reason).toMatch(/plan no longer includes bulk imports/);
  });

  it("the check is per company: another company's cancellation does not stop this one", async () => {
    const { message } = await queuedImport("acme");
    plans.delete("zed");
    expect(await processImportMessage(message, fakeDb)).toBe("processed");
  });

  it("a message already refused stays refused and writes nothing even if the company upgrades again", async () => {
    const { importId, message } = await queuedImport("acme");
    plans.delete("acme");
    await processImportMessage(message, fakeDb);
    plans.set("acme", "pro");
    const before = await orders("acme");
    expect(await processImportMessage(message, fakeDb)).toBe("skipped");
    expect(await orders("acme")).toBe(before);
    expect((await importRow(importId)).status).toBe("refused");
  });

  it("with billing switched off the old behaviour is unchanged", async () => {
    setBilling("false");
    const { message } = await queuedImport("acme");
    plans.delete("acme");
    expect(await processImportMessage(message, fakeDb)).toBe("processed");
  });
});

// ---- reports -----------------------------------------------------------------------------------------------------
async function begin(org = "acme") {
  const { reportId } = (await startReport(ctxOf(org), 2026, workflow as never)) as { reportId: string };
  return { reportId, params: [...workflow._runs().values()].at(-1)!.params as unknown };
}
const reportRow = async (reportId: string) => (await admin("SELECT status, stage, reason, summary FROM reports WHERE report_id = $1::uuid", [reportId]))[0]!;
const approve = (step: FakeStep) => { step.pendingEvent = { type: APPROVAL_EVENT, payload: { approvedBy: "admin-acme" } }; };

describe("a cancellation while a report is running or waiting", () => {
  it("on a paid plan the report publishes after approval", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep(); approve(step);
    expect(await runSalesReport(params, asStep(step), fakeDb)).toBe("published");
    expect((await reportRow(reportId)).status).toBe("published");
  });

  it("cancelled before the run starts: refused before a single order is read", async () => {
    const { reportId, params } = await begin();
    plans.delete("acme");
    const step = new FakeStep(); approve(step);
    expect(await runSalesReport(params, asStep(step), fakeDb)).toBe("refused");
    expect(step.executed).toEqual(["check starter", "refuse at start"]); // no "plan", no page was read
    expect(await reportRow(reportId)).toMatchObject({ status: "refused" });
    expect((await reportRow(reportId)).reason).toMatch(/plan no longer includes sales reports/);
  });

  it("cancelled while the finished report waits for approval: it is NOT published", async () => {
    const { reportId, params } = await begin();
    const step = new FakeStep(); approve(step);
    step.beforeEvent = () => { plans.delete("acme"); }; // the cancellation arrives while the run is parked
    expect(await runSalesReport(params, asStep(step), fakeDb)).toBe("refused");
    const row = await reportRow(reportId);
    expect(row.status).toBe("refused");
    expect(row.reason).toMatch(/plan no longer includes sales reports/);
    expect(step.executed).toContain("save report"); // the numbers had been read; they are simply never published
  });

  it("another company's cancellation does not stop this report", async () => {
    const { params } = await begin("acme");
    plans.delete("zed");
    const step = new FakeStep(); approve(step);
    expect(await runSalesReport(params, asStep(step), fakeDb)).toBe("published");
  });
});
