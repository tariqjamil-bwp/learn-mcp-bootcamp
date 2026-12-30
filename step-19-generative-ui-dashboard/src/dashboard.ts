// Step 19: builds the dashboard for show_dashboard. The model picks a `view`; this file fills the panels.
// Tenant rule: every number comes from sales.ts, which takes the company from `ctx` (the verified token)
// and runs the fixed SQL inside forTenant (row-level security). Nothing here reads a company from input.
import type { Row } from "./db";
import { answerQuestion, listOrders, salesSummary } from "./sales";
import type { TenantContext } from "./tenant";
import {
  MIN_FORECAST_MONTHS, type Panel, type Period, type Range, type View,
  fillMonths, forecastLine, percentChange, periodRange, previousRange,
} from "./dashboard-core";

export type DashboardInput = { view: View; period?: Period; from?: string; to?: string; limit: number; ahead: number };
export type Dashboard = { title: string; range: Range; panels: Panel[]; notes: string[] };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));

// Which period a view uses when the user did not say. Orders list: everything (newest first); the rest: a year.
const DEFAULT_PERIOD: Record<View, Period> = {
  overview: "last_12_months", trend: "last_12_months", forecast: "last_12_months",
  top_products: "last_12_months", top_customers: "last_12_months", recent_orders: "all",
};

function resolveRange(input: DashboardInput, today: Date): Range {
  // Dates typed by the user win over a named period.
  if (input.from || input.to) return { label: "the chosen dates", from: input.from ?? null, to: input.to ?? null };
  return periodRange(input.period ?? DEFAULT_PERIOD[input.view], today);
}

const kpiRow = (now: { revenue: number; orders: number; units: number }, before: { revenue: number; orders: number; units: number } | null): Panel[] => {
  const aov = now.orders > 0 ? Math.round((now.revenue / now.orders) * 100) / 100 : 0;
  const beforeAov = before && before.orders > 0 ? before.revenue / before.orders : 0;
  return [
    { type: "kpi", label: "Revenue", value: now.revenue, unit: "money", change: before ? percentChange(now.revenue, before.revenue) : null },
    { type: "kpi", label: "Orders", value: now.orders, unit: "count", change: before ? percentChange(now.orders, before.orders) : null },
    { type: "kpi", label: "Units sold", value: now.units, unit: "count", change: before ? percentChange(now.units, before.units) : null },
    { type: "kpi", label: "Average order", value: aov, unit: "money", change: before ? percentChange(aov, beforeAov) : null },
  ];
};

const totalsOf = (t: Row) => ({ revenue: num(t.revenue), orders: num(t.orders), units: num(t.units) });

export async function buildDashboard(ctx: TenantContext, input: DashboardInput, today: Date): Promise<Dashboard> {
  const range = resolveRange(input, today);
  const f = { from: range.from ?? undefined, to: range.to ?? undefined };
  const prev = previousRange(range);
  const notes: string[] = [];

  switch (input.view) {
    case "overview": {
      const [now, before, products] = await Promise.all([
        salesSummary(ctx, "month", { ...f, limit: 5 }),
        prev ? salesSummary(ctx, "month", { from: prev.from ?? undefined, to: prev.to ?? undefined, limit: 5 }) : Promise.resolve(null),
        answerQuestion(ctx, "top_products", { ...f, limit: 5 }),
      ]);
      const t = totalsOf(now.totals);
      if (t.orders === 0) notes.push(`No sales in ${range.label}. Try period "all" or another view.`);
      return {
        title: `Sales overview, ${range.label}`, range, notes,
        panels: [
          ...kpiRow(t, before ? totalsOf(before.totals) : null),
          { type: "series", title: "Revenue by month", unit: "money", points: now.rows.map((r) => ({ label: text(r.month), value: num(r.revenue), projected: false })) },
          { type: "bars", title: "Top products by revenue", unit: "money", rows: products.map((r) => ({ label: text(r.product), value: num(r.revenue) })) },
        ],
      };
    }

    case "trend": {
      const now = await salesSummary(ctx, "month", { ...f, limit: 5 });
      const t = totalsOf(now.totals);
      if (t.orders === 0) notes.push(`No sales in ${range.label}.`);
      return {
        title: `Monthly sales, ${range.label}`, range, notes,
        panels: [
          { type: "kpi", label: "Revenue", value: t.revenue, unit: "money", change: null },
          { type: "series", title: "Revenue by month", unit: "money", points: now.rows.map((r) => ({ label: text(r.month), value: num(r.revenue), projected: false })) },
          {
            type: "table", title: "Month by month",
            columns: [{ key: "month", label: "Month", kind: "text" }, { key: "orders", label: "Orders", kind: "count" }, { key: "revenue", label: "Revenue", kind: "money" }],
            rows: now.rows.map((r) => ({ month: text(r.month), orders: num(r.orders), revenue: num(r.revenue) })),
          },
        ],
      };
    }

    case "forecast": {
      // History = the full months inside the chosen period. The month that is still running is left out: it is not finished.
      const thisMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)).toISOString().slice(0, 10);
      const lastFullDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0)).toISOString().slice(0, 10);
      const to = range.to && range.to < thisMonthStart ? range.to : lastFullDay;
      const { rows } = await salesSummary(ctx, "month", { from: range.from ?? undefined, to, limit: 5 });
      // The SQL already stops at the end of last month; this filter makes sure of it even if a row slips through.
      const running = thisMonthStart.slice(0, 7);
      const history = fillMonths(rows.map((r) => ({ month: text(r.month), revenue: num(r.revenue) })).filter((p) => p.month < running)).slice(-12);
      const result = forecastLine(history, input.ahead);
      if (!result) {
        notes.push(`A forecast needs at least ${MIN_FORECAST_MONTHS} months of sales, and ${range.label} has ${history.length}. Try period "last_12_months" or "all".`);
        return {
          title: "Sales forecast", range, notes,
          panels: [{ type: "series", title: "Revenue by month", unit: "money", points: history.map((p) => ({ label: p.month, value: p.revenue, projected: false })) }],
        };
      }
      const last = history[history.length - 1]!;
      const next = result.projected[0]!;
      notes.push(
        `ESTIMATE: a straight line through the last ${history.length} month(s) of sales, carried forward ${input.ahead} month(s). It ignores seasons, price changes and new customers.`,
      );
      return {
        title: `Sales forecast, next ${input.ahead} month(s)`, range, notes,
        panels: [
          { type: "kpi", label: `Last full month (${last.month})`, value: last.revenue, unit: "money", change: null },
          { type: "kpi", label: `Forecast for ${next.month}`, value: next.revenue, unit: "money", change: percentChange(next.revenue, last.revenue) },
          { type: "kpi", label: "Trend per month", value: result.slopePerMonth, unit: "money", change: null },
          {
            type: "series", title: "Revenue by month: actual, then forecast", unit: "money",
            points: [
              ...history.map((p) => ({ label: p.month, value: p.revenue, projected: false })),
              ...result.projected.map((p) => ({ label: p.month, value: p.revenue, projected: true })),
            ],
          },
        ],
      };
    }

    case "top_products": {
      // salesSummary already returns the top products (its rows) next to the totals.
      const { totals, rows } = await salesSummary(ctx, "product", { ...f, limit: input.limit });
      const t = totalsOf(totals);
      if (rows.length === 0) notes.push(`No sales in ${range.label}.`);
      return {
        title: `Top products, ${range.label}`, range, notes,
        panels: [
          { type: "kpi", label: "Revenue", value: t.revenue, unit: "money", change: null },
          { type: "bars", title: "Revenue by product", unit: "money", rows: rows.map((r) => ({ label: text(r.product), value: num(r.revenue) })) },
          {
            type: "table", title: "Product detail",
            columns: [{ key: "product", label: "Product", kind: "text" }, { key: "category", label: "Category", kind: "text" }, { key: "units", label: "Units", kind: "count" }, { key: "revenue", label: "Revenue", kind: "money" }],
            rows: rows.map((r) => ({ product: text(r.product), category: text(r.category), units: num(r.units), revenue: num(r.revenue) })),
          },
        ],
      };
    }

    case "top_customers": {
      const { totals, rows } = await salesSummary(ctx, "customer", { ...f, limit: input.limit });
      const t = totalsOf(totals);
      if (rows.length === 0) notes.push(`No sales in ${range.label}.`);
      return {
        title: `Best customers, ${range.label}`, range, notes,
        panels: [
          { type: "kpi", label: "Revenue", value: t.revenue, unit: "money", change: null },
          { type: "bars", title: "Revenue by customer", unit: "money", rows: rows.map((r) => ({ label: text(r.customer), value: num(r.revenue) })) },
          {
            type: "table", title: "Customer detail",
            columns: [{ key: "customer", label: "Customer", kind: "text" }, { key: "city", label: "City", kind: "text" }, { key: "orders", label: "Orders", kind: "count" }, { key: "revenue", label: "Revenue", kind: "money" }],
            rows: rows.map((r) => ({ customer: text(r.customer), city: text(r.city), orders: num(r.orders), revenue: num(r.revenue) })),
          },
        ],
      };
    }

    case "recent_orders": {
      const page = await listOrders(ctx, { ...f, limit: input.limit });
      if (page === "bad_cursor") throw new Error("unreachable: no cursor is sent");
      if (page.orders.length === 0) notes.push(`No orders in ${range.label}.`);
      return {
        title: `Latest orders, ${range.label}`, range, notes,
        panels: [
          { type: "kpi", label: "Orders shown", value: page.orders.length, unit: "count", change: null },
          {
            type: "table", title: "Newest first",
            columns: [
              { key: "order_no", label: "Order", kind: "text" }, { key: "order_date", label: "Date", kind: "text" }, { key: "customer", label: "Customer", kind: "text" },
              { key: "units", label: "Units", kind: "count" }, { key: "total", label: "Total", kind: "money" },
            ],
            rows: page.orders.map((r) => ({ order_no: text(r.order_no), order_date: text(r.order_date), customer: text(r.customer), units: num(r.units), total: num(r.total) })),
          },
        ],
      };
    }
  }
}

// A few plain lines so the model (and a client with no screens) can read the dashboard without the picture.
export function dashboardText(d: Dashboard, currency: string): string {
  const lines: string[] = [d.title];
  for (const p of d.panels) {
    if (p.type === "kpi") lines.push(`${p.label}: ${p.value}${p.change !== null ? ` (${p.change >= 0 ? "+" : ""}${p.change}% vs the period before)` : ""}`);
    else if (p.type === "bars") lines.push(`${p.title}: ${p.rows.map((r) => `${r.label} ${r.value}`).join("; ") || "(none)"}`);
    else if (p.type === "series") lines.push(`${p.title}: ${p.points.map((r) => `${r.label}${r.projected ? " (forecast)" : ""} ${r.value}`).join("; ") || "(none)"}`);
    else lines.push(`${p.title}: ${p.rows.length} row(s)`);
  }
  lines.push(...d.notes, `Amounts are in ${currency}.`);
  return lines.join("\n");
}
