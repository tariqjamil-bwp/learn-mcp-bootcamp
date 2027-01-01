// The widget library: four small parts that every screen is built from (KPI card, bars, line, table).
// Each takes plain props and draws plain text. No part ever writes HTML from data: a customer called
// "<img onerror=...>" is shown as that text, because React escapes text.
import type { ReactNode } from "react";
import { format, formatChange, formatCount, formatMoney, num } from "./format";
import "./lib.css";

export type Unit = "money" | "count";

export function Notice({ children, kind = "info" }: { children: ReactNode; kind?: "info" | "error" }) {
  return <p className={kind === "error" ? "msg err" : "msg"} role={kind === "error" ? "alert" : "status"}>{children}</p>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function KpiCard({ label, value, unit, change }: { label: string; value: number; unit: Unit; change: number | null }) {
  const shown = formatChange(change);
  return (
    <div className="kpi">
      <span className="muted">{label}</span>
      <strong>{unit === "money" ? formatMoney(value) : formatCount(value)}</strong>
      {shown && <span className={change! >= 0 ? "delta up" : "delta down"}>{shown}<span className="sr"> compared with the period before</span></span>}
    </div>
  );
}

export function KpiRow({ cards }: { cards: { label: string; value: number; unit: Unit; change: number | null }[] }) {
  return <div className="kpis">{cards.map((c) => <KpiCard key={c.label} {...c} />)}</div>;
}

// A list, not a picture: screen readers read each label and value.
export function BarList({ title, unit, rows }: { title: string; unit: Unit; rows: { label: string; value: number }[] }) {
  if (rows.length === 0) return <Notice>Nothing to show for this period.</Notice>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <Section title={title}>
      <ul className="bars">
        {rows.map((r) => (
          <li className="bar" key={r.label}>
            <span className="label" title={r.label}>{r.label}</span>
            <span className="track" aria-hidden="true"><span className="fill" style={{ width: `${(Math.max(r.value, 0) / max) * 100}%` }} /></span>
            <span className="value">{format(unit, r.value)}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

const W = 520;
const H = 150;
const PAD = { l: 8, r: 8, t: 10, b: 22 };

// A line over time. Months after the last real one (projected: true) are drawn dashed, so a forecast never looks like a fact.
export function LineSeries({ title, unit, points }: { title: string; unit: Unit; points: { label: string; value: number; projected: boolean }[] }) {
  if (points.length === 0) return <Notice>Nothing to show for this period.</Notice>;
  const max = Math.max(...points.map((p) => p.value), 1);
  const x = (i: number) => PAD.l + (points.length === 1 ? (W - PAD.l - PAD.r) / 2 : (i / (points.length - 1)) * (W - PAD.l - PAD.r));
  const y = (v: number) => PAD.t + (1 - Math.max(v, 0) / max) * (H - PAD.t - PAD.b);
  const firstProjected = points.findIndex((p) => p.projected);
  const actual = firstProjected < 0 ? points : points.slice(0, firstProjected);
  const dashedFrom = firstProjected < 0 ? [] : points.slice(Math.max(firstProjected - 1, 0));
  const path = (list: typeof points, offset: number) => list.map((p, i) => `${i === 0 ? "M" : "L"}${x(i + offset).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  return (
    <Section title={title}>
      <svg className="line" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}, ${points.length} points`}>
        <line x1={PAD.l} x2={W - PAD.r} y1={H - PAD.b} y2={H - PAD.b} className="axis" />
        <path d={path(actual, 0)} className="actual" fill="none" />
        {dashedFrom.length > 1 && <path d={path(dashedFrom, Math.max(firstProjected - 1, 0))} className="projected" fill="none" />}
        {points.map((p, i) => <circle key={p.label} cx={x(i)} cy={y(p.value)} r={3} className={p.projected ? "dot projected" : "dot"} />)}
        <text x={PAD.l} y={H - 6} className="tick">{points[0]!.label}</text>
        <text x={W - PAD.r} y={H - 6} className="tick" textAnchor="end">{points[points.length - 1]!.label}</text>
      </svg>
      {/* The same numbers as text, for screen readers and for a host that cannot draw the line. */}
      <ul className="sr">{points.map((p) => <li key={p.label}>{p.label}{p.projected ? " (forecast)" : ""}: {format(unit, p.value)}</li>)}</ul>
      {firstProjected >= 0 && <p className="muted small">Dashed = forecast (an estimate from past sales).</p>}
    </Section>
  );
}

export type Column = { key: string; label: string; kind: "text" | "money" | "count" };
export function DataTable({ title, columns, rows }: { title: string; columns: Column[]; rows: Record<string, string | number | null>[] }) {
  if (rows.length === 0) return <Notice>No rows to show.</Notice>;
  return (
    <Section title={title}>
      <div className="scroll">
        <table>
          <thead>
            <tr>{columns.map((c) => <th key={c.key} className={c.kind === "text" ? "" : "right"}>{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {columns.map((c) => <td key={c.key} className={c.kind === "text" ? "" : "right"}>{c.kind === "text" ? String(r[c.key] ?? "") : format(c.kind, num(r[c.key]))}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
