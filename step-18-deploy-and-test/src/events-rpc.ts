// Step 15: answers the four events/* requests before the SDK sees them (the SDK has no Events runtime), the same
// way src/tasks.ts does for tasks/*. Every other request goes straight through.
//
// Sign-in comes first (index.ts): by the time a request is here, currentTenant() is the verified caller.
// Reading (events/list, events/poll) is open to every member. Changing something (subscribe, unsubscribe)
// counts toward the 20 write calls a minute.
import { SCOPE_READ, SCOPE_WRITE, methodScopeProblem } from "./guard";
import { z } from "zod";
import { EventsError, INVALID_PARAMS, listEvents, pollEvents, subscribeEvents, unsubscribeEvents } from "./events";
import { type TenantContext, currentTenant } from "./tenant";

const INTERNAL_ERROR = -32603;
const RESOURCE_EXHAUSTED = -32025;

const reply = (id: unknown, result: unknown) => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...(result as object) } });
const fail = (id: unknown, code: number, message: string, data?: unknown) => Response.json({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });

const PollParams = z.object({
  name: z.string().max(100),
  arguments: z.object({}).strict().optional(),
  cursor: z.string().max(200).nullable().optional(),
  maxAgeMs: z.number().int().min(0).optional(),
  maxEvents: z.number().int().min(1).optional(),
});

export function withEvents<A extends unknown[]>(next: (req: Request, ...rest: A) => Promise<Response>, limited: (ctx: TenantContext) => Promise<string | null>) {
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
    if (method !== "events/list" && method !== "events/poll" && method !== "events/subscribe" && method !== "events/unsubscribe") return next(req, ...rest);

    const ctx = currentTenant();
    // Step 16: the same scope rule as the tools. Listing and polling need sales:read; subscribing and unsubscribing need sales:write.
    const reads = method === "events/list" || method === "events/poll";
    const scopeRefusal = await methodScopeProblem(ctx, method, reads ? SCOPE_READ : SCOPE_WRITE);
    if (scopeRefusal) return fail(id, INVALID_PARAMS, scopeRefusal);
    try {
      if (method === "events/list") return reply(id, listEvents());
      if (method === "events/poll") {
        const p = PollParams.safeParse(params ?? {});
        if (!p.success) return fail(id, INVALID_PARAMS, "events/poll needs a name, and an empty arguments object if any. cursor is a string or null.");
        return reply(id, await pollEvents(ctx, p.data));
      }
      const wait = await limited(ctx);
      if (wait) return fail(id, RESOURCE_EXHAUSTED, wait, { limit: "write calls per minute" });
      if (method === "events/subscribe") return reply(id, await subscribeEvents(ctx, params));
      return reply(id, await unsubscribeEvents(ctx, params));
    } catch (error) {
      if (error instanceof EventsError) return fail(id, error.code, error.message, error.data);
      // Neon or Cloudflare failed. Labels only: a database error can quote customer data.
      console.error("events request failed", { method, name: (error as { name?: string }).name, code: (error as { code?: string }).code });
      return fail(id, INTERNAL_ERROR, "The events request could not be answered just now. Try again in a moment.");
    }
  };
}
