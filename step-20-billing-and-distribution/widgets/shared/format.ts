// Small helpers every widget uses. Server rows are untyped JSON, so values are checked, never trusted.
export const text = (v: unknown): string => (typeof v === "string" ? v : "");
export const num = (v: unknown): number => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
};

const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const count = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
export const formatMoney = (v: number) => money.format(v);
export const formatCount = (v: number) => count.format(v);
export const format = (unit: "money" | "count" | "text", v: unknown): string =>
  unit === "money" ? formatMoney(num(v)) : unit === "count" ? formatCount(num(v)) : text(v) || String(v ?? "");

// "+8.2%" or "-3.1%". null (nothing to compare) shows nothing.
export const formatChange = (change: number | null): string | null => (change === null ? null : `${change >= 0 ? "+" : ""}${change}%`);
