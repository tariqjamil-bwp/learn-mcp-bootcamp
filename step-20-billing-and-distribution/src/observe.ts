// Step 17: the two small tools behind "what did the server just do?".
//   logEvent(...)  one JSON line per thing that happened (a tool call, a queue message, a report run).
//                  Cloudflare stores it (Workers Logs) and every field can be searched and counted.
//   inSpan(...)    one timed box in the request's trace, so we can see WHERE the time went (Neon, a queue, a Workflow).
//
// Rule for both: labels, ids, counts and durations only. Never argument values, names, emails, tokens, SQL parameters
// or a raw error message (a Postgres error can quote a customer's email). Row-level security does not protect logs.
//
// Python picture: logEvent is `logger.info(json.dumps({...}))`, inSpan is `with tracer.start_as_current_span(name):`.
import { AsyncLocalStorage } from "node:async_hooks";
import { tracing } from "cloudflare:workers";

type Label = string | number | boolean | undefined;

export function logEvent(event: string, fields: Record<string, Label | string[]>): void {
  console.log(JSON.stringify({ event, ...fields }));
}

// What kind of trouble it was, so errors can be counted by cause. A fixed list: no free text gets in.
export type ErrorType =
  | "invalid_request" // refused before the tool ran: unknown tool, bad arguments, bad confirmation state
  | "missing_scope" // the client was not given this permission
  | "not_allowed" // the person's role does not allow it
  | "rate_limited"
  | "plan_limit" // the company's plan does not include this, or its monthly uses are spent (step 20)
  | "refused" // the tool ran and said no, with a reason the user can act on (unknown customer, empty draft ...)
  | "database"
  | "search" // the embedding model did not answer
  | "exception"; // a bug: something threw that nobody caught

// The label of a thrown error: a Postgres code such as 23505, or the class name. Never the message.
export function errorLabel(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  const label = typeof code === "string" || typeof code === "number" ? String(code) : typeof name === "string" ? name : "unknown";
  return /^[\w.-]{1,60}$/.test(label) ? label : "unknown";
}

export type SpanLike = { setAttribute(key: string, value: string | number | boolean): unknown };

// Runs fn inside a span. The span ends by itself when fn's promise settles, and spans opened inside fn nest under it.
// When tracing is off (tests, or traces disabled in wrangler.jsonc) fn still runs and nothing is recorded.
export function inSpan<T>(name: string, labels: Record<string, Label>, fn: (span: SpanLike) => Promise<T>): Promise<T> {
  return tracing.enterSpan(name, async (span) => {
    for (const [key, value] of Object.entries(labels)) if (value !== undefined) span.setAttribute(key, value);
    try {
      return await fn(span);
    } catch (error) {
      span.setAttribute("error.type", errorLabel(error)); // the label, not the exception: its message may quote customer data
      throw error;
    }
  });
}

// One note per tool call, carried through the async call like currentTenant() is. A helper deep inside a tool
// (databaseError in mcp.ts) writes the cause on it, and the guard, which logs the call, reads it.
export type CallNote = { errorType?: ErrorType; logged: boolean };
const notes = new AsyncLocalStorage<CallNote>();

export function withCallNote<T>(note: CallNote, fn: () => T): T {
  return notes.run(note, fn);
}
export function callNote(): CallNote | undefined {
  return notes.getStore();
}
export function noteError(type: ErrorType): void {
  const note = notes.getStore();
  if (note) note.errorType = type;
}
