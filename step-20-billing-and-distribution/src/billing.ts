// Step 20: plans, limits and the check that runs before every tool.
//
// The rule: the SERVER decides, on every call, whether this company's plan allows it. The model, the chat window and
// the widgets never decide, and a widget never holds a checkout. Payment happens on Stripe's own page (src/stripe.ts).
//
// Three pieces:
//   1. The catalogue below: what each plan includes and costs. It is code, so it is reviewed and tested like code.
//   2. The company's CURRENT plan: one D1 read per request (planFor, called from src/index.ts), like the role.
//   3. The usage counter: one Durable Object per company (org:<orgId>), which counts one call at a time, so twenty
//      calls at once cannot slip past the limit. (Python picture: one asyncio.Lock per company around a counter.)
import { env } from "cloudflare:workers";
import { inSpan } from "./observe";
import type { TenantContext } from "./tenant";
import { type UsageResult, companyStub } from "./user-state";

export const PLAN_IDS = ["free", "pro", "team"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type Feature = "imports" | "reports";

export type Plan = {
  id: PlanId;
  name: string;
  // US cents per month. 0 = no payment.
  priceCents: number;
  // "Uses" per calendar month (UTC). One ordinary tool call is one use; bigger jobs cost more (toolCost).
  // Sized from our own costs: an ordinary call is one Neon query plus a few Worker milliseconds, so even the Pro limit
  // costs us cents, while a report reads every order of the period and is billed as the large job it is.
  monthlyUses: number;
  features: readonly Feature[];
};

export const PLANS: Record<PlanId, Plan> = {
  free: { id: "free", name: "Free", priceCents: 0, monthlyUses: 100, features: [] },
  pro: { id: "pro", name: "Pro", priceCents: 2900, monthlyUses: 500, features: ["imports", "reports"] },
  team: { id: "team", name: "Team", priceCents: 9900, monthlyUses: 5000, features: ["imports", "reports"] },
};

export const isPlanId = (value: unknown): value is PlanId => typeof value === "string" && (PLAN_IDS as readonly string[]).includes(value);
export const isPaidPlan = (value: unknown): value is Exclude<PlanId, "free"> => isPlanId(value) && value !== "free";

// ---- what a call costs, and which feature it needs ---------------------------------------------------------------

// Never counted, never blocked: a company must always be able to see its plan and how to upgrade, even at the limit.
const FREE_OF_CHARGE = new Set(["get_my_plan", "upgrade_plan", "list_my_companies"]);
const FEATURE_OF: Record<string, Feature> = {
  bulk_import_orders: "imports",
  start_sales_report: "reports",
  generate_sales_report: "reports",
  approve_report: "reports",
};
export const IMPORT_COST = 5;
export const REPORT_BASE_COST = 10;
export const REPORT_COST_PER_MONTH = 5;

export function featureFor(tool: string): Feature | null {
  return FEATURE_OF[tool] ?? null;
}

// How many uses one call takes. `input` is the tool's already-validated arguments.
export function toolCost(tool: string, input?: unknown): number {
  if (FREE_OF_CHARGE.has(tool)) return 0;
  if (tool === "bulk_import_orders") return IMPORT_COST;
  if (tool === "start_sales_report" || tool === "generate_sales_report") {
    const months = Number((input as { months?: unknown } | undefined)?.months ?? 12);
    return REPORT_BASE_COST + REPORT_COST_PER_MONTH * (Number.isInteger(months) ? Math.min(36, Math.max(1, months)) : 12);
  }
  return 1;
}

// A job that would use this share of the month (or more) is confirmed with the user before it starts.
export const LARGE_SHARE_PERCENT = 10;
export function isLargeShare(plan: PlanId, cost: number): boolean {
  return cost > 1 && cost * 100 >= PLANS[plan].monthlyUses * LARGE_SHARE_PERCENT;
}

// ---- the period -----------------------------------------------------------------------------------------------

export const usagePeriod = (now = new Date()): string => now.toISOString().slice(0, 7); // "2026-12"
export function resetsOn(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

// ---- the company's current plan ---------------------------------------------------------------------------------

// Read from D1 every time, never remembered. No row, or a value we do not know, means the free plan (fail to the smallest plan).
export async function planFor(db: D1Database, orgId: string): Promise<PlanId> {
  const row = await db.prepare('SELECT "plan" FROM "company_billing" WHERE "org_id" = ?').bind(orgId).first<{ plan: string }>();
  return isPlanId(row?.plan) ? row.plan : "free";
}

export const billingEnforced = (): boolean => env.BILLING_ENFORCED === "true";

// The page that explains the plans. It is a public page with no company data, so it can be opened outside the chat.
export const plansUrl = (): string => `${env.BASE_URL}/plans`;

// ---- the check before a tool runs --------------------------------------------------------------------------------

export type Gate = { ok: true; charged: number; period: string } | { ok: false; message: string; kind: "feature" | "limit" | "unavailable" };

// Feature first (cheap, no counting), then the counter. Called by the guard for every tool, after the scope check.
// The counter is charged BEFORE the tool runs, so parallel calls cannot all pass a check and then all run; the guard hands
// the uses back if the call turns out to be a refusal or an error (refundCall).
export async function gateCall(ctx: TenantContext, tool: string, input?: unknown, now = new Date()): Promise<Gate> {
  const plan = PLANS[ctx.plan ?? "free"]; // a context without a plan is treated as the smallest one
  const feature = featureFor(tool);
  if (feature && !plan.features.includes(feature)) {
    return {
      ok: false,
      kind: "feature",
      message: `The ${plan.name} plan does not include ${feature === "imports" ? "bulk imports" : "sales reports"}, so ${tool} cannot run. Nothing was changed. A company admin can upgrade with the upgrade_plan tool (plans: ${plansUrl()}).`,
    };
  }
  const cost = toolCost(tool, input);
  if (cost === 0) return { ok: true, charged: 0, period: usagePeriod(now) };
  const period = usagePeriod(now);
  try {
    const result = await inSpan("billing charge", { "billing.plan": plan.id, "billing.cost": cost }, async () => (await companyStub(ctx).charge(period, cost, plan.monthlyUses)) as UsageResult);
    if (result.ok) return { ok: true, charged: cost, period };
    return {
      ok: false,
      kind: "limit",
      message:
        `Plan limit reached: the ${plan.name} plan allows ${plan.monthlyUses} uses a month and this company has used ${result.used}. ${tool} needs ${cost}. Nothing was changed. ` +
        `The count starts again on ${resetsOn(now)}. To continue now, a company admin can upgrade with the upgrade_plan tool, which gives a Stripe page that opens outside the chat (plans: ${plansUrl()}).`,
    };
  } catch (error) {
    // Fail CLOSED: if the counter cannot be reached we cannot know the limit holds, so a counted call does not run.
    console.error("usage counter failed", { name: (error as { name?: string }).name });
    return { ok: false, kind: "unavailable", message: "The plan check could not run just now, so nothing was changed. Try again in a moment." };
  }
}

// Gives the uses back (best effort) when a call that was charged did not do its work.
export async function refundCall(ctx: TenantContext, gate: Gate): Promise<void> {
  if (!gate.ok || gate.charged === 0) return;
  try {
    await companyStub(ctx).refund(gate.period, gate.charged);
  } catch (error) {
    console.error("usage refund failed", { name: (error as { name?: string }).name });
  }
}

// ---- background work ---------------------------------------------------------------------------------------------

// For queue consumers and Workflows, which have no token: does the company's plan, read from D1 NOW, still include this?
// A cancellation while work is queued is noticed here, at the next run-time check.
export async function planAllows(db: D1Database, orgId: string, feature: Feature): Promise<boolean> {
  if (!billingEnforced()) return true;
  return PLANS[await planFor(db, orgId)].features.includes(feature);
}
