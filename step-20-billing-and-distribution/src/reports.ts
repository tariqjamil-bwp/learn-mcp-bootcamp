// Step 13: year-end sales reports as a Cloudflare Workflow.
//
//   start_sales_report (tool)   insert a report row in Neon -> create a Workflow run -> answer at once with the id
//   runSalesReport (Workflow)   check the starter -> plan -> read the orders page by page -> save -> WAIT for an
//                               admin's approval -> re-check both people -> publish (or refuse)
//   get_report_status (tool)    read the row (and, for one report, the Workflow's own status)
//   approve_report (tool)       admin only: send the "approval" event to the run
//
// Python picture: a Workflow is a function whose every `await step.do(name, fn)` is `@cache_on_disk(name)`.
// If the process dies, the function starts again from the top, every finished step returns its saved
// result instead of running again, and the first unfinished step carries on. `waitForEvent` is
// `await queue.get()` that costs nothing while it waits, even for days.
//
// Tenant rule, same as every step: the company and user come from the verified token (the tools) or from
// the TenantEnvelope in the run's params (the Workflow). A Workflow run is NOT a login: authority is read
// from D1 again when the run starts and again right before it publishes, and every Neon query goes
// through forTenant, so row-level security applies exactly as it does for a tool call.
import { env, type WorkflowStep } from "cloudflare:workers";
import { z } from "zod";
import { planAllows } from "./billing";
import { forTenant, type Routing } from "./db";
import { routingFor } from "./imports";
import { inSpan } from "./observe";
import { ORG_CLAIM, type Role, type TenantContext, resolveTenant } from "./tenant";
import { TenantEnvelope, makeEnvelope, reportRunId } from "./tenant-names";

export const APPROVAL_EVENT = "approval"; // letters, digits, "-" and "_" only (a Workflows rule)
export const PAGE_SIZE = 500; // orders per page step
export const MAX_ORDERS = 50_000; // per report: 100 page steps, far below the 1,024 steps a Free run may have
export const TOP_N = 10; // products and customers shown in the report
export const APPROVAL_TIMEOUT = "7 days";
// Step 14: a report that covers more than a year of orders pauses and asks the person to confirm its size.
export const CONFIRM_EVENT = "confirm_size"; // event type: letters, digits, "-" and "_" only
export const CONFIRM_TIMEOUT = "1 hour";
export const LONG_REPORT_MONTHS = 12; // more months than this needs the person's yes
export const MAX_MONTHS = 36;
// Who may start a report. A member can already read every sales total, so a member may start one.
export const START_ROLES: readonly Role[] = ["admin", "member"];
// Who may approve (and so publish) one. Read from D1 right before publishing, never from the event.
export const APPROVE_ROLES: readonly Role[] = ["admin"];

// ---- the run's input and the approval event --------------------------------------------------
export const ReportParams = z.object({
  envelope: TenantEnvelope,
  reportId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
  // Step 14: the report covers the `months` months that END on 31 December of `year`. A run started by step 13
  // has no months, so it means one year.
  months: z.number().int().min(1).max(MAX_MONTHS).default(12),
});
export type ReportParams = z.infer<typeof ReportParams>;

// What the approval event carries. approve_report fills it from the verified token. The Workflow still
// re-checks that person in D1 before it publishes, so the event is a request, not a proof.
export const ApprovalEvent = z.object({ approvedBy: z.string().min(1) });

// The person's answer to "this report is big, run it?". The tasks layer fills it from the verified token; the
// Workflow still checks that this is the starter, and that the starter is still a member, before it goes on.
export const ConfirmEvent = z.object({ answeredBy: z.string().min(1), accept: z.boolean() });

// ---- the report ------------------------------------------------------------------------------
type Group = { key: string; label: string; orders: number; units: number; cents: number };
// What one page step returns: small, plain numbers and names, far below the 1 MiB a step result may have.
export type PagePartial = { lastId: number; orders: number; months: Group[]; products: Group[]; customers: Group[] };

export type ReportSummary = {
  year: number;
  months?: number; // absent on a step 13 report (one year)
  orders: number;
  units: number;
  revenue: number;
  byMonth: { month: string; orders: number; units: number; revenue: number }[];
  topProducts: { name: string; units: number; revenue: number }[];
  topCustomers: { name: string; orders: number; revenue: number }[];
};

// Money is added up in whole cents, so pages can be added in any order with no rounding drift.
const money = (cents: number) => Math.round(cents) / 100;

function addUp(into: Map<string, Group>, groups: Group[]): void {
  for (const g of groups) {
    const have = into.get(g.key);
    if (have) {
      have.orders += g.orders;
      have.units += g.units;
      have.cents += g.cents;
    } else into.set(g.key, { ...g });
  }
}

// Pure: the same partials always give the same report. That is what makes it safe to run outside a step.
export function mergePartials(year: number, partials: PagePartial[], monthCount = 12): ReportSummary {
  const months = new Map<string, Group>();
  // Every month of the period is listed, even an empty one, oldest first.
  const [startYear, startMonth] = periodStart(year, monthCount);
  for (let i = 0; i < monthCount; i++) {
    const d = new Date(Date.UTC(startYear, startMonth - 1 + i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    months.set(key, { key, label: key, orders: 0, units: 0, cents: 0 });
  }
  const products = new Map<string, Group>();
  const customers = new Map<string, Group>();
  let orders = 0;
  for (const p of partials) {
    orders += p.orders;
    addUp(months, p.months);
    addUp(products, p.products);
    addUp(customers, p.customers);
  }
  const top = (m: Map<string, Group>) => [...m.values()].sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label)).slice(0, TOP_N);
  const all = [...months.values()];
  return {
    year,
    ...(monthCount === 12 ? {} : { months: monthCount }),
    orders,
    units: all.reduce((n, g) => n + g.units, 0),
    revenue: money(all.reduce((n, g) => n + g.cents, 0)),
    byMonth: all.map((g) => ({ month: g.key, orders: g.orders, units: g.units, revenue: money(g.cents) })),
    topProducts: top(products).map((g) => ({ name: g.label, units: g.units, revenue: money(g.cents) })),
    topCustomers: top(customers).map((g) => ({ name: g.label, orders: g.orders, revenue: money(g.cents) })),
  };
}

// ---- SQL: fixed text, values as parameters ---------------------------------------------------
// The period is the `months` months that end on 31 December of `year`: [first day, day after the last day).
function periodStart(year: number, months: number): [number, number] {
  const d = new Date(Date.UTC(year + 1, 0 - months, 1));
  return [d.getUTCFullYear(), d.getUTCMonth() + 1];
}
export const periodBounds = (year: number, months = 12): [string, string] => {
  const [y, m] = periodStart(year, months);
  return [`${y}-${String(m).padStart(2, "0")}-01`, `${year + 1}-01-01`];
};

const PLAN_SQL = `SELECT count(*)::int AS total, coalesce(max(order_id), 0)::text AS max_id
                  FROM orders WHERE org_id = $1 AND order_date >= $2::date AND order_date < $3::date`;

// One page = the next PAGE_SIZE orders after $4 (keyset paging: stable even while new orders arrive, because
// $5 pins the newest order the plan step saw). Everything is added up in Postgres, so the Worker's
// CPU (10 ms per step on the Free plan) only ever handles a handful of small rows.
const PAGE_SQL = `
  WITH page AS (
    SELECT order_id, customer_id, order_date FROM orders
    WHERE org_id = $1 AND order_date >= $2::date AND order_date < $3::date AND order_id > $4::bigint AND order_id <= $5::bigint
    ORDER BY order_id LIMIT $6),
  lines AS (
    SELECT p.order_id, p.customer_id, to_char(p.order_date, 'YYYY-MM') AS month, i.product_id, i.quantity,
           round(i.quantity * i.unit_price * 100)::bigint AS cents
    FROM page p JOIN order_items i ON i.org_id = $1 AND i.order_id = p.order_id)
  SELECT 'month' AS kind, month AS key, month AS label, count(DISTINCT order_id)::int AS orders, sum(quantity)::int AS units, sum(cents)::bigint AS cents
    FROM lines GROUP BY month
  UNION ALL
  SELECT 'product', l.product_id::text, p.name, count(DISTINCT l.order_id)::int, sum(l.quantity)::int, sum(l.cents)::bigint
    FROM lines l JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id GROUP BY l.product_id, p.name
  UNION ALL
  SELECT 'customer', l.customer_id::text, c.name, count(DISTINCT l.order_id)::int, sum(l.quantity)::int, sum(l.cents)::bigint
    FROM lines l JOIN customers c ON c.org_id = $1 AND c.customer_id = l.customer_id GROUP BY l.customer_id, c.name
  UNION ALL
  SELECT 'page', coalesce(max(order_id), 0)::text, '', count(*)::int, 0, 0 FROM page`;

// ---- the Workflow's logic --------------------------------------------------------------------

// Only what the Workflow needs from Cloudflare's step object. Tests pass a fake that can fail and replay.
export type ReportStep = Pick<WorkflowStep, "do" | "waitForEvent">;

// A failed step is tried again: 5, 10, 20, 40 seconds. After that the whole run is marked Errored.
const STEP_CONFIG = { retries: { limit: 4, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" } as const;

export type ReportOutcome = "published" | "refused" | "failed" | "expired" | "dropped";

const REASON = {
  starter_gone: "The person who started this report is no longer a member of the company.",
  declined: "The size of this report was not confirmed, so it did not run.",
  nobody_confirmed: `Nobody confirmed the size of this report within ${CONFIRM_TIMEOUT}.`,
  cancelled: "This report was cancelled.",
  approver_gone: "The person who approved this report is no longer an admin of the company.",
  too_many: `This year has more than ${MAX_ORDERS} orders, which is more than one report can hold.`,
  expired: `Nobody approved this report within ${APPROVAL_TIMEOUT}.`,
  gave_up: "The report could not be completed. Start it again.",
  plan_ended: "The company's plan no longer includes sales reports (it was cancelled or changed), so this report was stopped.",
} as const;

// Moves a report from `from` to `to`. The WHERE on status is what makes every step safe to run twice.
export async function moveReport(routing: Routing, reportId: string, from: string[], to: string, stage: string, reason: string | null): Promise<void> {
  await forTenant(routing, (q) =>
    q("UPDATE reports SET status = $4, stage = $5, reason = $6, updated_at = now() WHERE org_id = $1 AND report_id = $2::uuid AND status = ANY($3::text[])", [routing.orgId, reportId, from, to, stage, reason]),
  );
}

// `limits` exists so tests can use small pages and a small ceiling; the Worker always uses the defaults.
export async function runSalesReport(params: unknown, step: ReportStep, db: D1Database = env.DB, limits: { pageSize?: number; maxOrders?: number } = {}): Promise<ReportOutcome> {
  const pageSize = limits.pageSize ?? PAGE_SIZE;
  const maxOrders = limits.maxOrders ?? MAX_ORDERS;
  const parsed = ReportParams.safeParse(params);
  if (!parsed.success) {
    console.error("report run dropped: bad params");
    return "dropped";
  }
  const { envelope, reportId, year, months } = parsed.data;
  const { orgId, userId } = envelope;
  const claims = (sub: string) => ({ sub, [ORG_CLAIM]: orgId });
  let routing: Routing | null = null;

  try {
    // 1. Authority at the start: is the starter STILL a member? (The tool checked a moment ago; a run may be
    //    queued for a while.) The result is saved, so a replay does not ask D1 again.
    const start = await step.do("check starter", STEP_CONFIG, async () => {
      const who = await resolveTenant(db, claims(userId));
      if ("response" in who || !START_ROLES.includes(who.ctx.role)) return { ok: false as const, reason: REASON.starter_gone };
      // Step 20: the plan is read from D1 now too. A cancellation while the run waited stops it here.
      if (!(await planAllows(db, orgId, "reports"))) return { ok: false as const, reason: REASON.plan_ended };
      return { ok: true as const };
    });
    // Which database this company uses: from D1, never from the params. A plain read, so repeating it on a replay is harmless.
    routing = await routingFor(db, orgId);
    if (!routing) return "dropped";
    if (!start.ok) {
      await step.do("refuse at start", STEP_CONFIG, () => moveReport(routing!, reportId, ["running"], "refused", "refused", start.reason).then(() => ({ done: true })));
      return "refused";
    }

    // 2. Plan: how many orders, and the newest order id. Saved once, so every page of this run uses the same ceiling.
    const [from, to] = periodBounds(year, months);
    const plan = await step.do("plan", STEP_CONFIG, async () => {
      const [row] = await forTenant(routing!, (q) => q(PLAN_SQL, [orgId, from, to]));
      const total = Number(row?.total ?? 0);
      const pages = Math.ceil(total / pageSize);
      if (total > maxOrders) {
        await moveReport(routing!, reportId, ["running"], "failed", "failed", REASON.too_many);
        return { total, pages: 0, maxId: 0, tooMany: true };
      }
      await forTenant(routing!, (q) =>
        q("UPDATE reports SET pages_total = $3, orders_total = $4, stage = 'reading orders', updated_at = now() WHERE org_id = $1 AND report_id = $2::uuid AND status = 'running'", [orgId, reportId, pages, total]),
      );
      return { total, pages, maxId: Number(row?.max_id ?? 0), tooMany: false };
    });
    if (plan.tooMany) return "failed";

    // 2b. Step 14: a report over more than a year of orders waits for the person's yes before it reads anything.
    //     The run stops here, costing nothing, until the tasks layer sends the answer (tasks/update).
    if (months > LONG_REPORT_MONTHS) {
      const paused = await step.do("ask to confirm size", STEP_CONFIG, async () => {
        const rows = await forTenant(routing!, (q) =>
          q("UPDATE reports SET status = 'needs_confirmation', stage = 'waiting for confirmation', updated_at = now() WHERE org_id = $1 AND report_id = $2::uuid AND status IN ('running', 'needs_confirmation') RETURNING 1", [orgId, reportId]),
        );
        return { paused: rows.length === 1 };
      });
      if (!paused.paused) return "failed"; // moved by something else (for example cancelled): leave it alone
      let answeredBy: string;
      let accept: boolean;
      try {
        const event = await step.waitForEvent<{ answeredBy: string; accept: boolean }>("wait for confirmation", { type: CONFIRM_EVENT, timeout: CONFIRM_TIMEOUT });
        const checked = ConfirmEvent.safeParse(event.payload);
        if (!checked.success) throw new Error("bad confirmation event");
        ({ answeredBy, accept } = checked.data);
      } catch {
        await step.do("mark unconfirmed", STEP_CONFIG, () => moveReport(routing!, reportId, ["needs_confirmation"], "expired", "expired", REASON.nobody_confirmed).then(() => ({ done: true })));
        return "expired";
      }
      // Authority when the answer arrives: the answer must come from the person who started the report, and
      // that person must STILL be a member (read from D1 now, not when the run began).
      const verdict = await step.do("check confirmation", STEP_CONFIG, async () => {
        const who = await resolveTenant(db, claims(userId));
        let refusal: string | null = null;
        if (answeredBy !== userId) refusal = REASON.starter_gone; // not the starter: refuse, never continue on someone else's yes
        else if ("response" in who || !START_ROLES.includes(who.ctx.role)) refusal = REASON.starter_gone;
        else if (!accept) refusal = REASON.declined;
        else if (!(await planAllows(db, orgId, "reports"))) refusal = REASON.plan_ended;
        if (refusal) {
          const state = refusal === REASON.declined ? "cancelled" : "refused";
          await moveReport(routing!, reportId, ["needs_confirmation"], state, state, refusal);
          return { go: false as const, state };
        }
        await moveReport(routing!, reportId, ["needs_confirmation"], "running", "reading orders", null);
        return { go: true as const, state: "running" };
      });
      if (!verdict.go) return verdict.state === "cancelled" ? "dropped" : "refused";
    }

    // 3. Read the orders page by page. Each page is its own step with its own saved result. `after` is built
    //    only from earlier step results, so a replay walks through the same pages in the same order.
    const partials: PagePartial[] = [];
    let after = 0;
    for (let page = 1; page <= plan.pages; page++) {
      const partial = await step.do(`read page ${page} of ${plan.pages}`, STEP_CONFIG, async () => {
        // Same page number, same `after`, same answer: reading is safe to repeat, and the progress update
        // sets absolute numbers, so a repeat changes nothing.
        return forTenant(routing!, async (q) => {
          const rows = await q(PAGE_SQL, [orgId, from, to, after, plan.maxId, pageSize]);
          const out: PagePartial = { lastId: after, orders: 0, months: [], products: [], customers: [] };
          for (const r of rows) {
            const group: Group = { key: String(r.key), label: String(r.label), orders: Number(r.orders), units: Number(r.units), cents: Number(r.cents) };
            if (r.kind === "page") {
              out.lastId = Number(r.key);
              out.orders = Number(r.orders);
            } else if (r.kind === "month") out.months.push(group);
            else if (r.kind === "product") out.products.push(group);
            else if (r.kind === "customer") out.customers.push(group);
          }
          await q("UPDATE reports SET pages_done = $3, stage = $4, updated_at = now() WHERE org_id = $1 AND report_id = $2::uuid AND status = 'running'", [orgId, reportId, page, `read page ${page} of ${plan.pages}`]);
          return out;
        });
      });
      partials.push(partial);
      after = partial.lastId;
    }

    // 4. Save the finished numbers and start waiting. Safe to repeat: if the first try saved them but its answer was
    //    lost, the second try finds the report already 'awaiting_approval' and writes the SAME numbers again (the
    //    summary is built only from saved step results). A report that was moved anywhere else is left alone.
    const summary = mergePartials(year, partials, months);
    const saved = await step.do("save report", STEP_CONFIG, async () => {
      const rows = await forTenant(routing!, (q) =>
        q(
          `UPDATE reports SET summary = $3::jsonb, status = 'awaiting_approval', stage = 'waiting for approval', pages_done = pages_total, updated_at = now()
           WHERE org_id = $1 AND report_id = $2::uuid AND status IN ('running', 'awaiting_approval') RETURNING 1`,
          [orgId, reportId, JSON.stringify(summary)],
        ),
      );
      return { saved: rows.length === 1 };
    });
    if (!saved.saved) return "failed"; // the report was moved by something else (for example marked failed)

    // 5. Wait for an admin. While it waits the run is parked at Cloudflare: no CPU, no memory, and it
    //    survives deploys and crashes. An event sent early is kept until this line is reached.
    let approvedBy: string;
    try {
      const event = await step.waitForEvent<{ approvedBy: string }>("wait for approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      const checked = ApprovalEvent.safeParse(event.payload);
      if (!checked.success) throw new Error("bad approval event");
      approvedBy = checked.data.approvedBy;
    } catch {
      // Timeout (or an event we cannot read). Record it instead of leaving the report waiting for ever.
      await step.do("mark expired", STEP_CONFIG, () => moveReport(routing!, reportId, ["awaiting_approval"], "expired", "expired", REASON.expired).then(() => ({ done: true })));
      return "expired";
    }

    // 6. Authority at publish time: read BOTH people from D1 now. Whatever was true when the run started, or
    //    when the approval was sent, no longer matters.
    const final = await step.do("publish", STEP_CONFIG, async () => {
      const approver = await resolveTenant(db, claims(approvedBy));
      const starter = await resolveTenant(db, claims(userId));
      let refusal: string | null = null;
      if ("response" in approver || !APPROVE_ROLES.includes(approver.ctx.role)) refusal = REASON.approver_gone;
      else if ("response" in starter || !START_ROLES.includes(starter.ctx.role)) refusal = REASON.starter_gone;
      else if (!(await planAllows(db, orgId, "reports"))) refusal = REASON.plan_ended; // cancelled while waiting for approval: do not publish
      return forTenant(routing!, async (q) => {
        if (refusal) {
          await q("UPDATE reports SET status = 'refused', stage = 'refused', reason = $3, updated_at = now() WHERE org_id = $1 AND report_id = $2::uuid AND status = 'awaiting_approval'", [orgId, reportId, refusal]);
        } else {
          await q(
            `UPDATE reports SET status = 'published', stage = 'published', approved_by = $3, published_at = now(), updated_at = now()
             WHERE org_id = $1 AND report_id = $2::uuid AND status = 'awaiting_approval'`,
            [orgId, reportId, approvedBy],
          );
        }
        // Return what the database says now, so a repeat of this step reports the same answer.
        const [row] = await q("SELECT status FROM reports WHERE org_id = $1 AND report_id = $2::uuid", [orgId, reportId]);
        return { status: String(row?.status ?? "failed") };
      });
    });
    return final.status === "published" ? "published" : final.status === "refused" ? "refused" : "failed";
  } catch (error) {
    // A step used up its retries. Say so in the report row if Neon will let us, then let the run end as Errored.
    console.error("report run failed", { name: (error as { name?: string }).name });
    if (routing) {
      await step
        .do("mark failed", { retries: { limit: 1, delay: "1 second" } }, () => moveReport(routing!, reportId, ["running", "awaiting_approval"], "failed", "failed", REASON.gave_up).then(() => ({ done: true })))
        .catch(() => {});
    }
    throw error;
  }
}

// ---- tools: start, status, approve ----------------------------------------------------------

type WorkflowHandle = Pick<Workflow<ReportParams>, "create" | "get">;

export type StartedReport = { reportId: string; year: number; months: number };

export async function startReport(ctx: TenantContext, year: number, workflow: Pick<Workflow<ReportParams>, "create"> = env.REPORT_WORKFLOW, months = 12): Promise<StartedReport | { problem: string }> {
  if (year > new Date().getUTCFullYear()) return { problem: "That year has not started yet. Choose this year or an earlier one." };
  const { orgId, userId } = ctx;
  // The row is written FIRST, so a Workflow run can never exist for a report that does not.
  const [created] = await forTenant(ctx, (q) =>
    q("INSERT INTO reports (org_id, started_by, report_year, report_months) VALUES ($1, $2, $3, $4) RETURNING report_id::text AS report_id", [orgId, userId, year, months]),
  );
  const reportId = String(created!.report_id);
  try {
    await inSpan("workflow create sales-report", { "tenant.org_id": orgId, "report.id": reportId }, () =>
      workflow.create({
        id: reportRunId(ctx, reportId),
        params: ReportParams.parse({ envelope: makeEnvelope(ctx, crypto.randomUUID()), reportId, year, months }),
      }),
    );
  } catch (error) {
    await moveReport(ctx, reportId, ["running"], "failed", "failed", "The report run could not be started.").catch(() => {});
    throw error;
  }
  return { reportId, year, months };
}

export type ReportState = "running" | "needs_confirmation" | "waiting_for_approval" | "published" | "refused" | "failed" | "expired" | "cancelled";

export type ReportView = {
  reportId: string;
  year: number;
  months: number;
  ordersTotal: number;
  state: ReportState;
  stage: string;
  pagesDone: number;
  pagesTotal: number;
  startedByYou: boolean;
  approvedByYou: boolean;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  // Cloudflare's own word for the run (queued, running, waiting, errored, complete ...). Only with an id.
  engine: string | null;
  summary: ReportSummary | null;
};

const STATE: Record<string, ReportState> = { running: "running", needs_confirmation: "needs_confirmation", cancelled: "cancelled", awaiting_approval: "waiting_for_approval", published: "published", refused: "refused", failed: "failed", expired: "expired" };

// The caller's company only (RLS + org_id). With an id: that report, its summary (once it exists) and the
// Workflow's own status. Without: the five newest, counts only.
export async function reportStatus(ctx: TenantContext, reportId?: string, workflow: Pick<Workflow<ReportParams>, "get"> = env.REPORT_WORKFLOW): Promise<ReportView[]> {
  const { orgId, userId } = ctx;
  const rows = await forTenant(ctx, (q) =>
    q(
      `SELECT report_id::text AS report_id, report_year, report_months, orders_total, created_at, updated_at, status, stage, pages_total, pages_done, reason,
              started_by = $2 AS started_by_you, coalesce(approved_by = $2, false) AS approved_by_you, summary
       FROM reports WHERE org_id = $1 AND ($3::uuid IS NULL OR report_id = $3::uuid)
       ORDER BY created_at DESC LIMIT 5`,
      [orgId, userId, reportId ?? null],
    ),
  );
  const out: ReportView[] = [];
  for (const r of rows) {
    const id = String(r.report_id);
    let engine: string | null = null;
    if (reportId) {
      // The row above proved the report is in THIS company, so only now do we build the run's name.
      try {
        engine = await inSpan("workflow status sales-report", { "tenant.org_id": orgId, "report.id": id }, async () => (await (await workflow.get(reportRunId(ctx, id))).status()).status);
      } catch {
        engine = null; // an old run that Cloudflare already cleaned up (completed runs are kept for days)
      }
    }
    let state = STATE[String(r.status)] ?? "failed";
    let reason = (r.reason as string | null) ?? null;
    // The row says "running" but Cloudflare says the run ended in an error: its retries ran out.
    if (state === "running" && (engine === "errored" || engine === "terminated")) {
      state = "failed";
      reason ??= "The report run stopped after its retries ran out. Start it again.";
    }
    out.push({
      reportId: id,
      year: Number(r.report_year),
      months: Number(r.report_months),
      ordersTotal: Number(r.orders_total),
      state,
      stage: String(r.stage),
      pagesDone: Number(r.pages_done),
      pagesTotal: Number(r.pages_total),
      startedByYou: r.started_by_you === true,
      approvedByYou: r.approved_by_you === true,
      reason,
      createdAt: new Date(r.created_at as string | Date).toISOString(),
      updatedAt: new Date(r.updated_at as string | Date).toISOString(),
      engine,
      summary: reportId && r.summary ? (r.summary as ReportSummary) : null,
    });
  }
  return out;
}

// A finished report as plain text, so the model can read it even if it ignores structuredContent.
export function reportText(s: ReportSummary): string {
  const money = (n: number) => n.toFixed(2);
  return [
    `${s.months ? `The ${s.months} months ending December ${s.year}` : `Year ${s.year}`}: ${s.orders} orders, ${s.units} units, revenue ${money(s.revenue)}.`,
    "By month:",
    ...s.byMonth.map((m) => `- ${m.month}: ${m.orders} orders, ${m.units} units, ${money(m.revenue)}`),
    "Top products:",
    ...s.topProducts.map((p) => `- ${p.name}: ${p.units} units, ${money(p.revenue)}`),
    "Top customers:",
    ...s.topCustomers.map((c) => `- ${c.name}: ${c.orders} orders, ${money(c.revenue)}`),
  ].join("\n");
}

export type ApproveResult = { sent: true } | { problem: string };

const NOT_WAITING: Record<ReportState, string> = {
  running: "This report is still being built. Check get_report_status until it says waiting_for_approval, then approve it.",
  needs_confirmation: "This report is waiting for its starter to confirm its size. It cannot be approved yet.",
  cancelled: "This report was cancelled and cannot be approved. Start a new one.",
  waiting_for_approval: "",
  published: "This report is already published.",
  refused: "This report was refused and cannot be approved. Start a new one.",
  failed: "This report failed and cannot be approved. Start a new one.",
  expired: "This report waited too long and expired. Start a new one.",
};

// Admin only. The role comes from the verified token and D1 (tenant.ts); the Workflow checks it AGAIN before it publishes.
export async function approveReport(ctx: TenantContext, reportId: string, workflow: WorkflowHandle = env.REPORT_WORKFLOW): Promise<ApproveResult> {
  if (!APPROVE_ROLES.includes(ctx.role)) return { problem: "Only a company admin can approve a report. Ask an admin of your company." };
  const [report] = await forTenant(ctx, (q) => q("SELECT status FROM reports WHERE org_id = $1 AND report_id = $2::uuid", [ctx.orgId, reportId]));
  // Another company's id looks exactly like an id that does not exist.
  if (!report) return { problem: "No report with that id in your company. Check the id." };
  const state = STATE[String(report.status)] ?? "failed";
  if (state !== "waiting_for_approval") return { problem: NOT_WAITING[state] };
  await inSpan("workflow approve sales-report", { "tenant.org_id": ctx.orgId, "report.id": reportId }, async () => {
    const run = await workflow.get(reportRunId(ctx, reportId));
    await run.sendEvent({ type: APPROVAL_EVENT, payload: { approvedBy: ctx.userId } });
  });
  return { sent: true };
}
