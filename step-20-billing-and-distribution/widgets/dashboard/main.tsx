// Dashboard: draws the result of show_dashboard. It is made ONLY from the widget library (shared/ui.tsx).
// The server decides which panels there are and fills them; this screen decides nothing about the data.
// A panel type this screen does not know is skipped, so a newer server can never break an older screen.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BarList, DataTable, KpiRow, LineSeries, Notice, type Column, type Unit } from "../shared/ui";
import { num, text } from "../shared/format";
import { useToolResult } from "../shared/host";
import "../shared/base.css";

type Panel =
  | { type: "kpi"; label: string; value: number; unit: Unit; change: number | null }
  | { type: "bars"; title: string; unit: Unit; rows: { label: string; value: number }[] }
  | { type: "series"; title: string; unit: Unit; points: { label: string; value: number; projected: boolean }[] }
  | { type: "table"; title: string; columns: Column[]; rows: Record<string, string | number | null>[] };
type Dashboard = { title: string; panels: Panel[]; notes: string[] };

const unit = (v: unknown): Unit => (v === "money" ? "money" : "count");

// Check every field. The result is data from a server, and a screen should not crash on a surprise.
function readDashboard(result: { structuredContent?: unknown }): Dashboard | null {
  const sc = result.structuredContent as { title?: unknown; panels?: unknown; notes?: unknown } | undefined;
  if (!sc || !Array.isArray(sc.panels)) return null;
  const panels: Panel[] = [];
  for (const p of sc.panels as Record<string, unknown>[]) {
    if (p.type === "kpi") panels.push({ type: "kpi", label: text(p.label), value: num(p.value), unit: unit(p.unit), change: typeof p.change === "number" ? p.change : null });
    else if (p.type === "bars" && Array.isArray(p.rows)) panels.push({ type: "bars", title: text(p.title), unit: unit(p.unit), rows: (p.rows as Record<string, unknown>[]).map((r) => ({ label: text(r.label), value: num(r.value) })) });
    else if (p.type === "series" && Array.isArray(p.points)) panels.push({ type: "series", title: text(p.title), unit: unit(p.unit), points: (p.points as Record<string, unknown>[]).map((r) => ({ label: text(r.label), value: num(r.value), projected: r.projected === true })) });
    else if (p.type === "table" && Array.isArray(p.columns) && Array.isArray(p.rows)) {
      const columns = (p.columns as Record<string, unknown>[]).map((c) => ({ key: text(c.key), label: text(c.label), kind: (c.kind === "money" || c.kind === "count" ? c.kind : "text") as Column["kind"] }));
      const rows = (p.rows as Record<string, unknown>[]).map((r) => Object.fromEntries(columns.map((c) => [c.key, typeof r[c.key] === "number" ? (r[c.key] as number) : typeof r[c.key] === "string" ? (r[c.key] as string) : null])));
      panels.push({ type: "table", title: text(p.title), columns, rows });
    }
  }
  return { title: text(sc.title), panels, notes: Array.isArray(sc.notes) ? sc.notes.map(text) : [] };
}

function DashboardScreen() {
  const { data, error } = useToolResult("Dashboard", readDashboard, "The dashboard could not be shown.");
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Notice>Loading dashboard…</Notice>;
  // KPI cards sit together in one row at the top; everything else keeps the server's order.
  const kpis = data.panels.filter((p): p is Extract<Panel, { type: "kpi" }> => p.type === "kpi");
  const rest = data.panels.filter((p) => p.type !== "kpi");
  return (
    <div>
      <h1 className="title">{data.title}</h1>
      {kpis.length > 0 && <KpiRow cards={kpis} />}
      {rest.map((p, i) =>
        p.type === "bars" ? <BarList key={i} title={p.title} unit={p.unit} rows={p.rows} />
        : p.type === "series" ? <LineSeries key={i} title={p.title} unit={p.unit} points={p.points} />
        : p.type === "table" ? <DataTable key={i} title={p.title} columns={p.columns} rows={p.rows} />
        : null,
      )}
      {data.notes.map((n, i) => <p key={i} className="muted small">{n}</p>)}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><DashboardScreen /></StrictMode>);
