// Step 19: the PURE half of the dashboard (no database, no Worker types), so it is easy to test.
//   - the panel shapes a screen can draw (the "approved parts" of book lesson 20.10),
//   - date periods ("last quarter") worked out by the SERVER, so the model never has to do date maths,
//   - a small straight-line forecast.
// The part that reads Neon is src/dashboard.ts. A Python twin of this file is python/dashboard_core.py.
import { z } from "zod";

// ---- the parts the dashboard screen can draw ---------------------------------------------------
// The model never writes screen code. It picks a `view`; the server fills these shapes; the screen
// (widgets/dashboard) only knows how to draw these four kinds. Anything else is not drawable.
const unit = z.enum(["money", "count"]);
export const PanelSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("kpi"), label: z.string(), value: z.number(), unit, change: z.number().nullable().describe("Percent change against the period before; null when there is nothing to compare.") }),
  z.object({ type: z.literal("bars"), title: z.string(), unit, rows: z.array(z.object({ label: z.string(), value: z.number() })) }),
  z.object({ type: z.literal("series"), title: z.string(), unit, points: z.array(z.object({ label: z.string(), value: z.number(), projected: z.boolean() })) }),
  z.object({
    type: z.literal("table"),
    title: z.string(),
    columns: z.array(z.object({ key: z.string(), label: z.string(), kind: z.enum(["text", "money", "count"]) })),
    rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  }),
]);
export type Panel = z.infer<typeof PanelSchema>;

export const VIEWS = ["overview", "trend", "forecast", "top_products", "top_customers", "recent_orders"] as const;
export type View = (typeof VIEWS)[number];

// ---- periods -----------------------------------------------------------------------------------
export const PERIODS = ["this_month", "last_month", "this_quarter", "last_quarter", "year_to_date", "last_12_months", "all"] as const;
export type Period = (typeof PERIODS)[number];
export type Range = { label: string; from: string | null; to: string | null };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

// `today` is passed in (never read here) so a test can fix the date.
export function periodRange(period: Period, today: Date): Range {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const q = Math.floor(m / 3) * 3; // first month of this quarter
  switch (period) {
    case "this_month":
      return { label: "this month", from: iso(utc(y, m, 1)), to: iso(utc(y, m + 1, 0)) };
    case "last_month":
      return { label: "last month", from: iso(utc(y, m - 1, 1)), to: iso(utc(y, m, 0)) };
    case "this_quarter":
      return { label: "this quarter", from: iso(utc(y, q, 1)), to: iso(utc(y, q + 3, 0)) };
    case "last_quarter":
      return { label: "last quarter", from: iso(utc(y, q - 3, 1)), to: iso(utc(y, q, 0)) };
    case "year_to_date":
      return { label: "this year so far", from: iso(utc(y, 0, 1)), to: iso(today) };
    case "last_12_months":
      return { label: "the last 12 months", from: iso(utc(y, m - 11, 1)), to: iso(utc(y, m + 1, 0)) };
    case "all":
      return { label: "all time", from: null, to: null };
  }
}

// The stretch of the same size that ends the day before `range` starts, to say "up 8% on before".
// Whole calendar months (a month, a quarter, 12 months) shift back by whole months, so "last quarter" is compared with the
// quarter before it, not with a 92-day window that starts on March 31. Any other range shifts back by its number of days.
// Not for "all": there is nothing before all time.
export function previousRange(range: Range): Range | null {
  if (!range.from || !range.to) return null;
  const from = new Date(`${range.from}T00:00:00Z`);
  const to = new Date(`${range.to}T00:00:00Z`);
  const endsMonth = new Date(to.getTime() + 86_400_000).getUTCDate() === 1;
  if (from.getUTCDate() === 1 && endsMonth) {
    const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth()) + 1;
    const y = from.getUTCFullYear();
    const m = from.getUTCMonth();
    return { label: "the period before", from: iso(utc(y, m - months, 1)), to: iso(utc(y, m, 0)) };
  }
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  const prevTo = new Date(from.getTime() - 86_400_000);
  const prevFrom = new Date(prevTo.getTime() - (days - 1) * 86_400_000);
  return { label: "the period before", from: iso(prevFrom), to: iso(prevTo) };
}

// Percent change, one decimal. null when the old value is 0 (a change from nothing is not a percent).
export function percentChange(now: number, before: number): number | null {
  if (!Number.isFinite(now) || !Number.isFinite(before) || before === 0) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

// ---- forecast ----------------------------------------------------------------------------------
export type MonthPoint = { month: string; revenue: number };

// Months run "YYYY-MM". Put a 0 in every month that has no sales, so a quiet month pulls the line down instead of vanishing.
export function fillMonths(points: MonthPoint[]): MonthPoint[] {
  if (points.length === 0) return [];
  const byMonth = new Map(points.map((p) => [p.month, p.revenue]));
  const sorted = [...byMonth.keys()].sort();
  const out: MonthPoint[] = [];
  let [y, m] = sorted[0]!.split("-").map(Number) as [number, number];
  const [endY, endM] = sorted[sorted.length - 1]!.split("-").map(Number) as [number, number];
  while (y < endY || (y === endY && m <= endM)) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push({ month: key, revenue: byMonth.get(key) ?? 0 });
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

export function nextMonths(last: string, count: number): string[] {
  let [y, m] = last.split("-").map(Number) as [number, number];
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    out.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return out;
}

export const MIN_FORECAST_MONTHS = 3;

// Least-squares straight line through the months, extended `ahead` months. An ESTIMATE from past sales only:
// it knows nothing about seasons, price changes or new customers, and the screen says so.
// Returns null when there is too little history (fewer than 3 months).
export function forecastLine(history: MonthPoint[], ahead: number): { slopePerMonth: number; projected: MonthPoint[] } | null {
  const n = history.length;
  if (n < MIN_FORECAST_MONTHS || ahead < 1) return null;
  const xs = history.map((_, i) => i);
  const meanX = (n - 1) / 2;
  const meanY = history.reduce((s, p) => s + p.revenue, 0) / n;
  let num = 0;
  let den = 0;
  for (const x of xs) {
    num += (x - meanX) * (history[x]!.revenue - meanY);
    den += (x - meanX) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const intercept = meanY - slope * meanX;
  const months = nextMonths(history[n - 1]!.month, ahead);
  const projected = months.map((month, i) => ({ month, revenue: Math.max(0, Math.round((intercept + slope * (n + i)) * 100) / 100) }));
  return { slopePerMonth: Math.round(slope * 100) / 100, projected };
}
