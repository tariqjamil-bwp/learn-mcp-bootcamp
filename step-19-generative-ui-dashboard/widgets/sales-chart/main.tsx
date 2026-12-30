// SalesChart: shows the result of get_sales_summary as bars (by month, product or customer).
// Step 19: built from the widget library (shared/ui.tsx), the same parts the dashboard uses.
// Like the orders table, the page holds no data and sends no company id: the numbers arrive in the tool result.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BarList, KpiRow, Notice } from "../shared/ui";
import { num } from "../shared/format";
import { useToolResult } from "../shared/host";
import "../shared/base.css";

type Summary = { groupBy: string; revenue: number; orders: number; units: number; bars: { label: string; value: number }[] };

// The label column is named after the grouping: month, product or customer.
function readSummary(result: { structuredContent?: unknown }): Summary | null {
  const sc = result.structuredContent as { groupBy?: unknown; totals?: Record<string, unknown>; rows?: unknown } | undefined;
  if (!sc || !Array.isArray(sc.rows) || typeof sc.groupBy !== "string") return null;
  const key = sc.groupBy;
  const bars = sc.rows.map((r: Record<string, unknown>) => ({ label: String(r[key] ?? ""), value: num(r.revenue) }));
  return { groupBy: key, revenue: num(sc.totals?.revenue), orders: num(sc.totals?.orders), units: num(sc.totals?.units), bars };
}

function SalesChart() {
  const { data, error } = useToolResult("SalesChart", readSummary, "The sales summary could not be shown.");
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Notice>Loading sales…</Notice>;
  if (data.bars.length === 0) return <Notice>No sales in this period.</Notice>;
  return (
    <div>
      <KpiRow cards={[
        { label: "Revenue", value: data.revenue, unit: "money", change: null },
        { label: "Orders", value: data.orders, unit: "count", change: null },
        { label: "Units", value: data.units, unit: "count", change: null },
      ]} />
      <BarList title={`Revenue by ${data.groupBy}`} unit="money" rows={data.bars} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><SalesChart /></StrictMode>);
