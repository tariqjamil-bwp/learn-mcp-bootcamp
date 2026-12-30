// The Workflow class Cloudflare runs (step 13). It lives in the same Worker as /mcp: index.ts exports it,
// wrangler.jsonc binds it as REPORT_WORKFLOW, and the tools start runs with env.REPORT_WORKFLOW.create().
// All the logic is in runSalesReport (src/reports.ts) so tests can run it with a fake step.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { type ReportParams, runSalesReport } from "./reports";

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  // The returned value is the run's "output", shown by instance.status() and in the dashboard.
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<{ outcome: string }> {
    // event.payload is validated again inside: a run's params are input like any other.
    return { outcome: await runSalesReport(event.payload, step, this.env.DB) };
  }
}
