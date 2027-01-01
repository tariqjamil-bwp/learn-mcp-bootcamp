// Step 14: the MCP Tasks extension (io.modelcontextprotocol/tasks) on top of the step 13 Workflow.
//
//   tools/call generate_sales_report   -> a task handle at once (CreateTaskResult), if the client opted in
//   tasks/get                          -> the task's status; once it is done, the report as the tool's result
//   tasks/update                       -> the person's answer to "this report is big, run it?"
//   tasks/cancel                       -> stops the Workflow run
//
// The SDK we use has no Tasks runtime, so this file answers those four requests itself, BEFORE the SDK sees
// them (withTasks wraps the handler). Everything else goes straight through.
//
// A task has no storage of its own. The task id IS the Workflow run's name (org_<company>_report_<uuid>), and
// the state is read from the same Neon row the step 13 tools read. So any copy of the stateless Worker can
// answer for any task, and there is nothing to keep in sync.
//
// Tenant rule (the same as every step): the company and the user come from the verified token (currentTenant),
// never from the request. A task id from another company is refused exactly like one that never existed:
// it must equal the run name built from OUR company and a report id, and the report must be found in OUR
// company's rows (row-level security) before anything else happens.
import { billingEnforced, gateCall, isLargeShare, refundCall, toolCost } from "./billing";
import { SCOPE_READ, SCOPE_WRITE, methodScopeProblem } from "./guard";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { CONFIRM_EVENT, MAX_MONTHS, type ReportParams, type ReportView, moveReport, reportStatus, reportText, startReport } from "./reports";
import { inSpan } from "./observe";
import { type TenantContext, currentTenant } from "./tenant";
import { reportRunId } from "./tenant-names";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
export const TASK_TOOL = "generate_sales_report";
export const INPUT_KEY = "confirm_size"; // the one question a report task can ask

const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000; // how long the Workflow run and the report row are kept
const POLL_MS = 2000;
const POLL_WAITING_MS = 5000; // a task waiting for a person need not be asked every two seconds

// JSON-RPC error codes (the same numbers the SDK uses).
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";
type CallToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

export type Task = {
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number;
  pollIntervalMs: number;
  inputRequests?: Record<string, unknown>;
  result?: CallToolResult;
  error?: { code: number; message: string };
};

// ---- the task id --------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The report id inside a task id, or null. The id is accepted only if it is EXACTLY the run name this
// company would have built for that report: a name that starts with another company's id never matches.
export function reportIdFromTaskId(ctx: Pick<TenantContext, "orgId">, taskId: string): string | null {
  const at = taskId.lastIndexOf("_report_");
  if (at < 0) return null;
  const reportId = taskId.slice(at + "_report_".length);
  if (!UUID.test(reportId)) return null;
  return reportRunId(ctx, reportId) === taskId ? reportId : null;
}

// ---- report state -> task ------------------------------------------------------------------------

const confirmQuestion = (v: ReportView) => ({
  [INPUT_KEY]: {
    method: "elicitation/create",
    params: {
      mode: "form",
      message:
        `This report covers ${v.months} months (${v.ordersTotal} orders), which is more than a year of sales. ` +
        "Reading that many orders takes longer and uses more of the database. Run it?",
      requestedSchema: {
        type: "object",
        properties: { confirm: { type: "boolean", title: "Run this report", description: "Yes runs the report. No cancels it." } },
        required: ["confirm"],
      },
    },
  },
});

function statusMessage(v: ReportView): string {
  if (v.state === "needs_confirmation") return `Waiting for you to confirm a ${v.months}-month report (${v.ordersTotal} orders).`;
  if (v.state === "running") return v.pagesTotal > 0 ? `Reading orders: ${v.pagesDone} of ${v.pagesTotal} pages.` : `Planning the report (${v.stage}).`;
  if (v.state === "waiting_for_approval") return "The numbers are ready. They are NOT published until an admin approves the report with approve_report.";
  if (v.state === "published") return "The report is published.";
  return v.reason ?? `The report ${v.state}.`;
}

// What the original tool call would have returned, now that the numbers exist.
function reportResult(v: ReportView): CallToolResult {
  const published = v.state === "published";
  const head = `Report ${v.reportId} (${v.year}${v.months === 12 ? "" : `, ${v.months} months`}): ${published ? "published" : "ready, NOT published yet. An admin must approve it with approve_report"}.`;
  return {
    content: [{ type: "text", text: v.summary ? `${head}\n${reportText(v.summary)}` : head }],
    structuredContent: { report: { reportId: v.reportId, year: v.year, months: v.months, state: v.state, stage: v.stage, pagesDone: v.pagesDone, pagesTotal: v.pagesTotal, reason: v.reason, summary: v.summary } },
  };
}

// Lifecycle: working, input required, completed, failed, cancelled. Each one is read from the report row.
// "completed" means the numbers are saved: publishing is a separate, admin-only step (approve_report), so a
// task never publishes anything by itself.
export function taskFromView(v: ReportView, taskId: string): Task {
  const base = { taskId, createdAt: v.createdAt, lastUpdatedAt: v.updatedAt, ttlMs: TASK_TTL_MS, pollIntervalMs: POLL_MS };
  const message = statusMessage(v);
  switch (v.state) {
    case "running":
      return { ...base, status: "working", statusMessage: message };
    case "needs_confirmation":
      return { ...base, status: "input_required", statusMessage: message, pollIntervalMs: POLL_WAITING_MS, inputRequests: confirmQuestion(v) };
    case "waiting_for_approval":
    case "published":
      return { ...base, status: "completed", statusMessage: message, result: reportResult(v) };
    case "cancelled":
      return { ...base, status: "cancelled", statusMessage: message };
    default:
      // refused, failed, expired: `reason` is a fixed sentence we wrote, never text from a user.
      return { ...base, status: "failed", statusMessage: message, error: { code: INTERNAL_ERROR, message } };
  }
}

// ---- the four operations -----------------------------------------------------------------------

type Flow = Pick<Workflow<ReportParams>, "create" | "get">;
export type TaskProblem = { problem: string };
const NOT_FOUND = "No task with that id in your company. Check the id.";

async function viewOf(ctx: TenantContext, taskId: string, workflow: Flow): Promise<ReportView | null> {
  const reportId = reportIdFromTaskId(ctx, taskId);
  if (!reportId) return null;
  const [view] = await reportStatus(ctx, reportId, workflow);
  return view ?? null;
}

export async function getTask(ctx: TenantContext, taskId: string, workflow: Flow = env.REPORT_WORKFLOW): Promise<Task | TaskProblem> {
  const view = await viewOf(ctx, taskId, workflow);
  return view ? taskFromView(view, taskId) : { problem: NOT_FOUND };
}

export async function startReportTask(ctx: TenantContext, year: number, months: number, workflow: Flow = env.REPORT_WORKFLOW): Promise<Task | TaskProblem> {
  const started = await startReport(ctx, year, workflow, months);
  if ("problem" in started) return started;
  const taskId = reportRunId(ctx, started.reportId);
  const view = await viewOf(ctx, taskId, workflow);
  return view ? taskFromView(view, taskId) : { problem: NOT_FOUND };
}

// The answer to the question in `inputRequests`. Only the person who started the report may answer it,
// and the Workflow checks that again (and that they are still a member) when it receives the event.
const Elicit = z.object({ action: z.enum(["accept", "decline", "cancel"]), content: z.object({ confirm: z.boolean() }).optional() });
export async function updateTask(ctx: TenantContext, taskId: string, inputResponses: Record<string, unknown>, workflow: Flow = env.REPORT_WORKFLOW): Promise<{ ok: true } | TaskProblem> {
  const view = await viewOf(ctx, taskId, workflow);
  if (!view) return { problem: NOT_FOUND };
  // Same company is not enough: this is somebody else's report in the same company.
  if (!view.startedByYou) return { problem: NOT_FOUND };
  // Unknown or already answered keys are ignored (the spec says so), and so is an answer when nothing is asked.
  if (view.state !== "needs_confirmation" || !(INPUT_KEY in inputResponses)) return { ok: true };
  const answer = Elicit.safeParse(inputResponses[INPUT_KEY]);
  if (!answer.success) return { problem: "The answer is not valid: send action 'accept' with content {confirm: true or false}." };
  const accept = answer.data.action === "accept" && answer.data.content?.confirm === true;
  await inSpan("workflow confirm sales-report", { "tenant.org_id": ctx.orgId, "report.id": view.reportId }, async () => {
    const run = await workflow.get(reportRunId(ctx, view.reportId));
    await run.sendEvent({ type: CONFIRM_EVENT, payload: { answeredBy: ctx.userId, accept } });
  });
  return { ok: true };
}

// Stops the run. The starter may cancel, and so may an admin. A task that is already finished is left alone
// (finished means finished), which is also what makes cancelling twice safe.
export async function cancelTask(ctx: TenantContext, taskId: string, workflow: Flow = env.REPORT_WORKFLOW): Promise<{ ok: true } | TaskProblem> {
  const view = await viewOf(ctx, taskId, workflow);
  if (!view) return { problem: NOT_FOUND };
  if (!view.startedByYou && ctx.role !== "admin") return { problem: NOT_FOUND };
  if (view.state !== "running" && view.state !== "needs_confirmation") return { ok: true };
  try {
    await inSpan("workflow cancel sales-report", { "tenant.org_id": ctx.orgId, "report.id": view.reportId }, async () => (await workflow.get(taskId)).terminate());
  } catch {
    // The run already ended by itself (or Cloudflare cleaned it up). The row update below still decides the state.
  }
  await moveReport(ctx, view.reportId, ["running", "needs_confirmation"], "cancelled", "cancelled", "This report was cancelled.");
  return { ok: true };
}

// ---- the HTTP layer ---------------------------------------------------------------------------

const GenerateArgs = z.object({
  year: z.number().int().min(2000).max(2100),
  months: z.number().int().min(1).max(MAX_MONTHS).default(12),
});
// An empty or odd id is "no such task", like any other wrong id (an id that is not a string is a plain bad request).
const TaskIdParams = z.object({ taskId: z.string().max(200) });

export function clientOptedIn(params: unknown): boolean {
  const meta = (params as { _meta?: Record<string, unknown> } | null)?._meta;
  const caps = meta?.[CLIENT_CAPABILITIES_KEY] as { extensions?: Record<string, unknown> } | undefined;
  return typeof caps?.extensions === "object" && caps.extensions !== null && TASKS_EXTENSION in caps.extensions;
}

const reply = (id: unknown, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
const fail = (id: unknown, code: number, message: string) => Response.json({ jsonrpc: "2.0", id, error: { code, message } });

// Wraps the MCP handler. `limited` is the step 11 per-user write limit: it returns a sentence when the limit
// is reached, or null when the call may go on.
export function withTasks<A extends unknown[]>(next: (req: Request, ...rest: A) => Promise<Response>, limited: (ctx: TenantContext) => Promise<string | null>) {
  return async (req: Request, ...rest: A): Promise<Response> => {
    if (req.method !== "POST") return next(req, ...rest);
    let body: { id?: unknown; method?: unknown; params?: unknown };
    try {
      body = (await req.clone().json()) as typeof body;
    } catch {
      return next(req, ...rest); // not JSON: the SDK answers with its own parse error
    }
    if (typeof body !== "object" || body === null || typeof body.method !== "string") return next(req, ...rest);
    const { id, method, params } = body;
    const isTaskMethod = method === "tasks/get" || method === "tasks/update" || method === "tasks/cancel";
    const startsTask = method === "tools/call" && (params as { name?: unknown } | null)?.name === TASK_TOOL && clientOptedIn(params);
    if (!isTaskMethod && !startsTask) return next(req, ...rest);

    const ctx = currentTenant();
    // Step 16: the same scope rule as the tools. Reading a task needs sales:read; starting, answering or cancelling one needs sales:write.
    const scopeRefusal = await methodScopeProblem(ctx, method === "tools/call" ? TASK_TOOL : method, method === "tasks/get" ? SCOPE_READ : SCOPE_WRITE);
    if (scopeRefusal) return startsTask ? reply(id, { content: [{ type: "text", text: scopeRefusal }], isError: true }) : fail(id, INVALID_PARAMS, scopeRefusal);
    try {
      if (startsTask) {
        const args = GenerateArgs.safeParse((params as { arguments?: unknown }).arguments ?? {});
        if (!args.success) return fail(id, INVALID_PARAMS, "year must be a whole year (2000 to 2100) and months a whole number from 1 to 36.");
        // Step 20: this request is answered before the tool guard sees it, so the plan check runs here too: the same gate, the same
        // counter. A task cannot ask the "this is a large share of your month" question, so a large job is sent to start_sales_report.
        let gate: Awaited<ReturnType<typeof gateCall>> | undefined;
        if (billingEnforced()) {
          gate = await gateCall(ctx, TASK_TOOL, args.data);
          if (!gate.ok) return reply(id, { content: [{ type: "text", text: gate.message }], isError: true });
          if (isLargeShare(ctx.plan ?? "free", toolCost(TASK_TOOL, args.data))) {
            await refundCall(ctx, gate);
            return reply(id, { content: [{ type: "text", text: "This report uses a large share of the company's monthly uses and must be confirmed by the user first, which a task cannot ask. Use start_sales_report instead; it asks the user to confirm. Nothing was started." }], isError: true });
          }
        }
        const wait = await limited(ctx);
        if (wait) {
          if (gate) await refundCall(ctx, gate);
          return reply(id, { content: [{ type: "text", text: wait }], isError: true });
        }
        let task: Awaited<ReturnType<typeof startReportTask>>;
        try {
          task = await startReportTask(ctx, args.data.year, args.data.months);
        } catch (error) {
          if (gate) await refundCall(ctx, gate); // the start threw (the Workflow or Neon is down): nothing ran, so nothing is charged
          throw error;
        }
        if ("problem" in task) {
          if (gate) await refundCall(ctx, gate);
          return reply(id, { content: [{ type: "text", text: task.problem }], isError: true });
        }
        return reply(id, { resultType: "task", ...task });
      }

      const parsed = TaskIdParams.safeParse(params);
      if (!parsed.success) return fail(id, INVALID_PARAMS, "taskId is required.");
      const { taskId } = parsed.data;

      if (method === "tasks/get") {
        const task = await getTask(ctx, taskId);
        return "problem" in task ? fail(id, INVALID_PARAMS, task.problem) : reply(id, { resultType: "complete", ...task });
      }
      // update and cancel change something, so they count toward the limit of 20 write calls a minute.
      const wait = await limited(ctx);
      if (wait) return fail(id, INTERNAL_ERROR, wait);
      if (method === "tasks/update") {
        const inputResponses = (params as { inputResponses?: unknown }).inputResponses;
        if (typeof inputResponses !== "object" || inputResponses === null || Array.isArray(inputResponses)) return fail(id, INVALID_PARAMS, "inputResponses is required.");
        const done = await updateTask(ctx, taskId, inputResponses as Record<string, unknown>);
        return "problem" in done ? fail(id, INVALID_PARAMS, done.problem) : reply(id, {});
      }
      const done = await cancelTask(ctx, taskId);
      return "problem" in done ? fail(id, INVALID_PARAMS, done.problem) : reply(id, {});
    } catch (error) {
      // Neon or Cloudflare failed. Labels only: a database error can quote customer data.
      console.error("task request failed", { method, name: (error as { name?: string }).name, code: (error as { code?: string }).code });
      return fail(id, INTERNAL_ERROR, "The task could not be read just now. Try again in a moment.");
    }
  };
}

