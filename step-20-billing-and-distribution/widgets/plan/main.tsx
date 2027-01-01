// PlanCard: shows the result of get_my_plan: the company's plan, how much of the month is used, and what is included.
// Step 20 rule: NO checkout in here. The card holds no company data, sends no company id, and has no payment form or button
// that spends money. To upgrade, the person asks the assistant, which returns a Stripe page that opens outside the chat.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { KpiRow, Notice, Section } from "../shared/ui";
import { num, text } from "../shared/format";
import { useToolResult } from "../shared/host";
import "../shared/base.css";

type Plan = { name: string; used: number; limit: number; remaining: number; resetsOn: string; features: string[]; role: string; hint: string };

function readPlan(result: { structuredContent?: unknown }): Plan | null {
  const sc = result.structuredContent as Record<string, unknown> | undefined;
  if (!sc || typeof sc.planName !== "string") return null;
  return {
    name: sc.planName, used: num(sc.used), limit: num(sc.monthlyLimit), remaining: num(sc.remaining), resetsOn: text(sc.resetsOn),
    features: Array.isArray(sc.features) ? sc.features.map(String) : [], role: text(sc.role), hint: text(sc.upgradeHint),
  };
}

function PlanCard() {
  const { data, error } = useToolResult("PlanCard", readPlan, "The plan could not be shown.");
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Notice>Loading your plan…</Notice>;
  const pct = data.limit > 0 ? Math.min(100, Math.round((data.used / data.limit) * 100)) : 0;
  return (
    <div>
      <KpiRow cards={[
        { label: `${data.name} plan: uses this month`, value: data.used, unit: "count", change: null },
        { label: "Left", value: data.remaining, unit: "count", change: null },
        { label: "Monthly limit", value: data.limit, unit: "count", change: null },
      ]} />
      <Section title="Usage">
        <div style={{ height: 10, borderRadius: 5, background: "rgba(128,128,128,0.2)", overflow: "hidden" }} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ width: `${pct}%`, height: "100%", background: pct >= 90 ? "#cf222e" : "#0969da" }} />
        </div>
        <p>{pct}% used. Starts again on {data.resetsOn}.</p>
        <p>{data.features.length ? `Includes: ${data.features.join(", ")}.` : "Everyday tools only (no bulk imports or reports)."}</p>
      </Section>
      {data.hint ? <Notice>{data.hint}</Notice> : null}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><PlanCard /></StrictMode>);
