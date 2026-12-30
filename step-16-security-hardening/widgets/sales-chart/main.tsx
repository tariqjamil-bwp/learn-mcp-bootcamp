// SalesChart: shows the result of get_sales_summary as bars (by month, product or customer).
// Like the orders table, the page holds no data and sends no company id: the numbers arrive in the tool result.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared/base.css";
import "./style.css";

type Bar = { label: string; revenue: number };
type Summary = { groupBy: string; revenue: number; orders: number; units: number; bars: Bar[] };

const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
};

// The label column is named after the grouping: month, product or customer.
function readSummary(result: { structuredContent?: unknown }): Summary | null {
  const sc = result.structuredContent as { groupBy?: unknown; totals?: Record<string, unknown>; rows?: unknown } | undefined;
  if (!sc || !Array.isArray(sc.rows) || typeof sc.groupBy !== "string") return null;
  const key = sc.groupBy;
  const bars = sc.rows.map((r: Record<string, unknown>) => ({ label: String(r[key] ?? ""), revenue: num(r.revenue) }));
  return { groupBy: key, revenue: num(sc.totals?.revenue), orders: num(sc.totals?.orders), units: num(sc.totals?.units), bars };
}

const money = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function SalesChart() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { app } = useApp({
    appInfo: { name: "SalesChart", version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    onAppCreated: (a) => {
      a.ontoolresult = (r) => {
        const s = readSummary(r);
        if (r.isError || !s) {
          setError(r.content?.find((c) => c.type === "text")?.text ?? "The sales summary could not be shown.");
          return;
        }
        setError(null);
        setSummary(s);
      };
    },
  });
  useHostStyles(app, app?.getHostContext());

  if (error) return <p className="msg err" role="alert">{error}</p>;
  if (!summary) return <p className="msg">Loading sales…</p>;
  if (summary.bars.length === 0) return <p className="msg">No sales in this period.</p>;

  const max = Math.max(...summary.bars.map((b) => b.revenue), 1);
  return (
    <div>
      <div className="totals">
        <div><span className="muted">Revenue</span><strong>{money.format(summary.revenue)}</strong></div>
        <div><span className="muted">Orders</span><strong>{summary.orders}</strong></div>
        <div><span className="muted">Units</span><strong>{summary.units}</strong></div>
      </div>
      {/* A list, not a picture: screen readers read each label and value. */}
      <ul className="bars" aria-label={`Revenue by ${summary.groupBy}`}>
        {summary.bars.map((b) => (
          <li className="bar" key={b.label}>
            <span className="label" title={b.label}>{b.label}</span>
            <span className="track" aria-hidden="true"><span className="fill" style={{ display: "block", width: `${(b.revenue / max) * 100}%` }} /></span>
            <span className="value">{money.format(b.revenue)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><SalesChart /></StrictMode>);
