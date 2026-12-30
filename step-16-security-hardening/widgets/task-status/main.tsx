// TaskStatus: the progress of a sales report, then the finished report.
//
// Two ways in, one screen:
//  - The tool result says "started" ({ reportId, state: "running" }): the widget then asks get_report_status
//    every 2 seconds THROUGH THE HOST until the report is done. This works in every client, with or without Tasks.
//  - The result already holds the finished report ({ report: { summary } }, what a completed task returns):
//    the widget just shows it, no polling.
// The widget holds no company data and never sends a company or user id: get_report_status takes the company
// from the verified token. It can only ever see the signed-in person's own company.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared/base.css";
import "./style.css";

type Summary = { year: number; months?: number; orders: number; units: number; revenue: number; byMonth: { month: string; revenue: number }[] };
type Report = { reportId: string; year: number; months: number; state: string; stage: string; pagesDone: number; pagesTotal: number; reason: string | null; summary: Summary | null };

// Done = nothing more will change without somebody acting (waiting_for_approval waits for an admin).
const DONE = new Set(["waiting_for_approval", "published", "refused", "failed", "expired", "cancelled"]);
const LABEL: Record<string, string> = {
  running: "Working", needs_confirmation: "Waiting for your confirmation", waiting_for_approval: "Ready, not published",
  published: "Published", refused: "Refused", failed: "Failed", expired: "Expired", cancelled: "Cancelled",
};
const money = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function readReport(structured: unknown): Report | null {
  const sc = structured as { report?: Partial<Report>; reports?: Partial<Report>[] } & Partial<Report> | undefined;
  const r: Partial<Report> | undefined = sc?.report ?? sc?.reports?.[0] ?? sc;
  if (!r || typeof r.reportId !== "string") return null;
  return {
    reportId: r.reportId, year: Number(r.year ?? 0), months: Number(r.months ?? 12), state: String(r.state ?? "running"), stage: String(r.stage ?? ""),
    pagesDone: Number(r.pagesDone ?? 0), pagesTotal: Number(r.pagesTotal ?? 0), reason: typeof r.reason === "string" ? r.reason : null,
    summary: (r.summary as Summary | null | undefined) ?? null,
  };
}

function TaskStatus() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { app } = useApp({
    appInfo: { name: "TaskStatus", version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    onAppCreated: (a) => {
      a.ontoolresult = (r) => {
        const rep = readReport(r.structuredContent);
        if (r.isError || !rep) {
          setError(r.content?.find((c) => c.type === "text")?.text ?? "The report could not be shown.");
          return;
        }
        setError(null);
        setReport(rep);
      };
    },
  });
  useHostStyles(app, app?.getHostContext());

  // Poll until the report is done. The report id is the only thing sent, and the server checks it belongs to the caller's company.
  const id = report?.reportId;
  const done = report ? DONE.has(report.state) || report.summary !== null : false;
  useEffect(() => {
    if (!app || !id || done) return;
    let stop = false;
    const timer = setInterval(async () => {
      try {
        const r = await app.callServerTool({ name: "get_report_status", arguments: { report_id: id } });
        const next = readReport(r.structuredContent);
        if (!stop && next) setReport(next);
      } catch {
        // A missed poll is harmless: the next one tries again.
      }
    }, 2000);
    return () => { stop = true; clearInterval(timer); };
  }, [app, id, done]);

  if (error) return <p className="msg err" role="alert">{error}</p>;
  if (!report) return <p className="msg">Starting the report…</p>;

  const pct = report.pagesTotal > 0 ? Math.round((report.pagesDone / report.pagesTotal) * 100) : report.state === "running" ? 5 : 100;
  const bad = ["refused", "failed", "expired", "cancelled"].includes(report.state);
  const s = report.summary;
  const max = s ? Math.max(...s.byMonth.map((m) => m.revenue), 1) : 1;
  return (
    <div>
      <div className="head">
        <strong>Sales report {report.year}{report.months === 12 ? "" : `, ${report.months} months`}</strong>
        <span className={`badge ${bad ? "bad" : report.state === "published" ? "ok" : ""}`} role="status">{LABEL[report.state] ?? report.state}</span>
      </div>
      {report.state === "running" && (
        <>
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ width: `${pct}%` }} /></div>
          <div className="muted">{report.pagesTotal > 0 ? `${report.pagesDone} of ${report.pagesTotal} pages of orders read` : "Planning the report…"}</div>
        </>
      )}
      {report.state === "needs_confirmation" && <p className="msg">This report is large. Answer the question in the chat to run or cancel it.</p>}
      {report.reason && <p className="err" role="alert">{report.reason}</p>}
      {s && (
        <>
          <div className="totals">
            <div><span className="muted">Revenue</span><strong>{money.format(s.revenue)}</strong></div>
            <div><span className="muted">Orders</span><strong>{s.orders}</strong></div>
            <div><span className="muted">Units</span><strong>{s.units}</strong></div>
          </div>
          <ul className="bars" aria-label="Revenue by month">
            {s.byMonth.map((m) => (
              <li className="bar" key={m.month}>
                <span className="muted">{m.month}</span>
                <span className="track" aria-hidden="true"><span className="fill" style={{ width: `${(m.revenue / max) * 100}%` }} /></span>
                <span className="value">{money.format(m.revenue)}</span>
              </li>
            ))}
          </ul>
          {report.state === "waiting_for_approval" && <p className="muted notice">Not published yet: an admin must approve it with approve_report.</p>}
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><TaskStatus /></StrictMode>);
