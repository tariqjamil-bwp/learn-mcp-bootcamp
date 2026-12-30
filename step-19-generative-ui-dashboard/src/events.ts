// Step 15: the MCP Events extension (io.modelcontextprotocol/events).
//
//   events/list          which events this server offers, and how a client can receive each one
//   events/poll          "anything new since my cursor?"  (the client asks; the server keeps no state for it)
//   events/subscribe     "POST new events to my https URL"  (webhook; kept in the person's UserState object)
//   events/unsubscribe   stop that
//   list_recent_events   an ordinary tool with the same data, for clients that do not speak Events yet
//
// How an event is born and travels (the "outbox" pattern):
//   1. create_order (or a bulk import row) saves the order AND the event rows in ONE Neon transaction.
//      If the order is rolled back, so is the event. If the order exists, so does its event.
//   2. After the commit, one small message goes on the order-events queue. The tool does not wait for any
//      client, so a slow webhook receiver can never slow create_order down.
//   3. The queue consumer reads the company's not-yet-dispatched events, finds who subscribed, re-checks
//      that each subscriber is STILL a member (D1), and asks that person's UserState object to POST it.
//   4. Poll clients and list_recent_events read the same rows. A lost queue message loses nothing.
//
// Not offered: "push" (events/stream). It needs a connection held open for every subscriber, which a
// stateless Worker cannot do. event types therefore list delivery ["poll", "webhook"], and NOTES.md says why.
//
// Tenant rule, as in every step: company and user come from the verified token (currentTenant) or from the
// queue message's TenantEnvelope; every query goes through forTenant (forced row-level security) AND filters
// on org_id. A cursor holds no company, so a forged cursor can only move the start of YOUR OWN company's stream.
//
// Event data is UNTRUSTED text, like any tool result: a customer name could contain instructions. Payloads stay
// small (ids, totals, a customer NAME, never an email) and the model is told to treat them as data.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { type Query, forTenant } from "./db";
import { errorLabel, inSpan, logEvent } from "./observe";
import { ORG_CLAIM, type TenantContext, resolveTenant, routingFor } from "./tenant";
import { TenantEnvelope, makeEnvelope } from "./tenant-names";
import { userStub } from "./user-state";
import { checkCallbackUrl, isValidSecret, postWebhook, sameText } from "./webhook";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
// Step 18: the same code runs in staging and production, and each environment has its OWN queues
// (order-events-step-18 and order-events-step-18-staging). So the handler recognises a queue by the shape of its
// name, not by one fixed name: "order-events-..." is ours, and a name ending in "-dlq" is its dead-letter queue.
export const isEventsQueue = (queue: string): boolean => queue.startsWith("order-events-");
export const isDeadLetterQueue = (queue: string): boolean => queue.endsWith("-dlq");
export const ORDER_CREATED = "order.created";
export const THRESHOLD_REACHED = "sales.threshold_reached";

export const RETENTION_DAYS = 30; // events older than this are deleted; a cursor older than this is "truncated"
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const DEFAULT_TTL_MS = 60 * 60 * 1000; // a webhook subscription lasts 1 hour unless refreshed
export const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_TTL_MS = 60 * 1000;
export const POLL_MS = 10_000;
export const MAX_POLL_EVENTS = 100;
const DISPATCH_BATCH = 50;
const MAX_ATTEMPTS = 4; // matches max_retries in wrangler.jsonc; after the last try the event stays pollable

// JSON-RPC error codes from the Events spec (and the generic one for bad input).
export const INVALID_PARAMS = -32602;
export const NOT_FOUND = -32023;
export const FORBIDDEN = -32024;
export const UNSUPPORTED = -32026;
export const CALLBACK_ENDPOINT_ERROR = -32027;
export class EventsError extends Error {
  constructor(public code: number, message: string, public data?: Record<string, unknown>) {
    super(message);
  }
}

// ---- the two event types ---------------------------------------------------------------------------------

export const EVENT_TYPES = [
  {
    name: ORDER_CREATED,
    title: "Order created",
    // Documented here because this is the contract: what fires it, and exactly what the payload may hold.
    description: "Fires when an order is saved for the company (create_order, submit_draft or a bulk import row). Carries the order id, order number, date, total and the customer's NAME only.",
    delivery: ["poll", "webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      properties: {
        orderId: { type: "string" },
        orderNo: { type: "string" },
        orderDate: { type: "string", format: "date" },
        total: { type: "number" },
        customer: { type: "string", description: "Customer name. Untrusted text." },
      },
      required: ["orderId", "orderNo", "orderDate", "total", "customer"],
      additionalProperties: false,
    },
  },
  {
    name: THRESHOLD_REACHED,
    title: "Monthly sales target reached",
    description:
      "Fires once per month and target when the month's sales total first reaches the company's sales_threshold setting (set with update_company_settings; 0 turns it off). " +
      "Carries the month, the total and the threshold.",
    delivery: ["poll", "webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      properties: { month: { type: "string", pattern: "^\\d{4}-\\d{2}$" }, total: { type: "number" }, threshold: { type: "number" } },
      required: ["month", "total", "threshold"],
      additionalProperties: false,
    },
  },
] as const;

const EVENT_NAMES: readonly string[] = EVENT_TYPES.map((t) => t.name);

export type Occurrence = { eventId: string; name: string; timestamp: string; data: Record<string, unknown>; cursor?: string };

// ---- cursors ---------------------------------------------------------------------------------------------
// "<seq>.<issued at, ms>" in base64url: opaque to the client. It holds no company and no secret.

export function encodeCursor(seq: number | string, issuedAt = Date.now()): string {
  return btoa(`${seq}.${issuedAt}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(cursor: string): { seq: string; issuedAt: number } | null {
  try {
    const m = /^(\d{1,18})\.(\d{10,15})$/.exec(atob(cursor.replace(/-/g, "+").replace(/_/g, "/")));
    return m ? { seq: m[1]!, issuedAt: Number(m[2]) } : null;
  } catch {
    return null;
  }
}

// ---- emitting (inside the order's transaction) ------------------------------------------------------------

const round2 = (n: number) => Math.round(n * 100) / 100;

// Called by createOrderWith with the connection of the order's own transaction.
export async function recordOrderEvents(
  q: Query,
  orgId: string,
  order: { orderId: string; orderNo: string; orderDate: string; customer: string; total: number },
  actor: string,
): Promise<void> {
  // One writer at a time per company, until this transaction commits. That makes "higher seq" mean "committed
  // later", so a poller that remembers a cursor can never skip an event that commits a moment after it.
  await q("SELECT pg_advisory_xact_lock(hashtext($1))", [`events:${orgId}`]);
  const insert = `INSERT INTO events (org_id, event_id, name, occurred_at, data, caused_by, dedupe_key)
                  VALUES ($1, $2, $3, now(), $4::jsonb, $5, $6) ON CONFLICT (org_id, dedupe_key) DO NOTHING`;
  await q(insert, [orgId, `evt_order_${order.orderId}`, ORDER_CREATED, JSON.stringify({ orderId: order.orderId, orderNo: order.orderNo, orderDate: order.orderDate, total: order.total, customer: order.customer }), actor, `order:${order.orderId}`]);

  // Monthly target. 0 (the default) means "no target": nothing to watch.
  const [settings] = await q("SELECT sales_threshold::float8 AS t FROM company_settings WHERE org_id = $1", [orgId]);
  const threshold = Number(settings?.t ?? 0);
  if (!(threshold > 0)) return;
  const month = order.orderDate.slice(0, 7);
  const [row] = await q(
    `SELECT coalesce(sum(oi.quantity * oi.unit_price), 0)::float8 AS total
     FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < ($2::date + interval '1 month')`,
    [orgId, `${month}-01`],
  );
  const after = round2(Number(row?.total ?? 0));
  const before = round2(after - order.total);
  // "Crossed" = was below the target before THIS order and is at or above it now. The unique dedupe key means a
  // month and a target can fire only once, even if two orders cross it at the same moment.
  if (before < threshold && after >= threshold) {
    await q(insert, [orgId, `evt_thr_${month}_${threshold}`, THRESHOLD_REACHED, JSON.stringify({ month, total: after, threshold }), actor, `thr:${month}:${threshold}`]);
  }
}

// After the commit: one small message so the consumer delivers the new events. If the queue is down the order
// is still saved, and the events stay pollable; the next message for the company delivers the backlog.
export async function announceEvents(ctx: Pick<TenantContext, "orgId" | "userId">, queue: Pick<Queue, "send"> = env.ORDER_EVENTS): Promise<void> {
  try {
    await inSpan("queue send order-events", { "tenant.org_id": ctx.orgId }, () => queue.send({ envelope: makeEnvelope(ctx, crypto.randomUUID()) }));
  } catch (error) {
    console.error("event announcement failed", { name: (error as { name?: string }).name });
  }
}

// ---- reading: poll and list_recent_events -----------------------------------------------------------------

function occurrence(r: Record<string, unknown>): Occurrence & { cursor: string } {
  return {
    eventId: String(r.event_id),
    name: String(r.name),
    timestamp: new Date(String(r.occurred_at)).toISOString(),
    data: r.data as Record<string, unknown>,
    cursor: encodeCursor(String(r.seq)),
  };
}

export type PollParams = { name: string; cursor?: string | null; maxAgeMs?: number; maxEvents?: number };
export type PollResult = { events: Occurrence[]; cursor: string | null; truncated: boolean; hasMore: boolean; nextPollMs: number };

export async function pollEvents(ctx: TenantContext, p: PollParams): Promise<PollResult> {
  if (!EVENT_NAMES.includes(p.name)) throw new EventsError(NOT_FOUND, `Unknown event type: ${p.name.slice(0, 60)}. Call events/list to see the types.`, { kind: "event" });
  const { orgId } = ctx;
  const limit = Math.min(Math.max(p.maxEvents ?? 50, 1), MAX_POLL_EVENTS);
  const start = p.cursor == null ? null : decodeCursor(p.cursor);
  if (p.cursor != null && !start) throw new EventsError(INVALID_PARAMS, "The cursor is not one this server issued. Poll again with cursor null to start from now.");

  return forTenant(ctx, async (q) => {
    const [top] = await q("SELECT coalesce(max(seq), 0)::text AS seq FROM events WHERE org_id = $1", [orgId]);
    const latest = String(top!.seq);
    // null cursor = "from now": replay nothing and hand back a position.
    if (!start) return { events: [], cursor: encodeCursor(latest), truncated: false, hasMore: false, nextPollMs: POLL_MS };

    // Older than we keep, or from a position that does not exist here: say so instead of pretending nothing was missed.
    const truncated = Date.now() - start.issuedAt > RETENTION_MS || BigInt(start.seq) > BigInt(latest);
    const from = truncated ? "0" : start.seq;
    const rows = await q(
      `SELECT seq::text AS seq, event_id, name, occurred_at, data FROM events
       WHERE org_id = $1 AND seq > $2::bigint AND name = $3
         AND ($4::bigint IS NULL OR occurred_at >= now() - ($4::bigint * interval '1 millisecond'))
       ORDER BY events.seq LIMIT $5`,
      [orgId, from, p.name, p.maxAgeMs ?? null, limit + 1],
    );
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    // The new position: the last event handed out, or (nothing new) how far we looked.
    const nextSeq = page.length > 0 ? String(page[page.length - 1]!.seq) : BigInt(latest) > BigInt(from) ? latest : from;
    return { events: page.map(occurrence), cursor: encodeCursor(nextSeq), truncated, hasMore, nextPollMs: POLL_MS };
  });
}

export type RecentEvents = { events: Occurrence[]; cursor: string | null; hasMore: boolean };

// For the list_recent_events tool: the newest events (any type, or one type), oldest first.
// With `cursor` it continues from there instead, the way a poll would.
export async function recentEvents(ctx: TenantContext, p: { name?: string; limit: number; cursor?: string }): Promise<RecentEvents | "bad_cursor"> {
  const { orgId } = ctx;
  const start = p.cursor ? decodeCursor(p.cursor) : null;
  if (p.cursor && !start) return "bad_cursor";
  return forTenant(ctx, async (q) => {
    const rows = start
      ? await q("SELECT seq::text AS seq, event_id, name, occurred_at, data FROM events WHERE org_id = $1 AND seq > $2::bigint AND ($3::text IS NULL OR name = $3) ORDER BY events.seq LIMIT $4", [orgId, start.seq, p.name ?? null, p.limit + 1])
      : (await q("SELECT seq::text AS seq, event_id, name, occurred_at, data FROM events WHERE org_id = $1 AND ($2::text IS NULL OR name = $2) ORDER BY events.seq DESC LIMIT $3", [orgId, p.name ?? null, p.limit + 1])).reverse();
    // With a cursor, the extra row is the NEXT page's first. Without one, it is the OLDEST row we cut off.
    const hasMore = rows.length > p.limit;
    const page = start ? rows.slice(0, p.limit) : rows.slice(rows.length - Math.min(rows.length, p.limit));
    const last = page[page.length - 1];
    return { events: page.map(occurrence), cursor: last ? encodeCursor(String(last.seq)) : null, hasMore };
  });
}

// What the model may do next, in words WE wrote. Never built from event data.
export function nextStepFor(e: Occurrence): string | null {
  if (e.name === THRESHOLD_REACHED) {
    const month = typeof e.data.month === "string" ? e.data.month.slice(0, 4) : "this year";
    return `The monthly target was reached. If the user wants, offer to start a year-end report for ${month} with generate_sales_report, or show a sales chart with get_sales_summary.`;
  }
  return null;
}

// ---- webhook subscriptions ---------------------------------------------------------------------------------

const SubscribeParams = z.object({
  name: z.string().max(100),
  arguments: z.object({}).strict().optional(),
  delivery: z.object({ mode: z.string().max(20), url: z.string().max(600), secret: z.string().max(200) }),
  cursor: z.string().max(200).nullable().optional(),
  maxAgeMs: z.number().int().min(0).optional(),
  ttlMs: z.number().int().min(1).nullable().optional(),
});
const UnsubscribeParams = z.object({
  name: z.string().max(100),
  arguments: z.object({}).strict().optional(),
  delivery: z.object({ url: z.string().max(600) }),
});

// The same (person, url, event, arguments) always gives the same id, so subscribing twice is a refresh.
// The id is a routing label, not a key: no method accepts it as input.
async function subscriptionId(ctx: Pick<TenantContext, "orgId" | "userId">, url: string, name: string): Promise<string> {
  const text = JSON.stringify({ principal: `${ctx.orgId}:${ctx.userId}`, url, name, arguments: {} });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return "sub_" + [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const badParams = (error: z.ZodError) =>
  new EventsError(INVALID_PARAMS, `Invalid parameters: ${error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "params"} ${i.message}`).join("; ")}. Event arguments must be an empty object.`);

export async function subscribeEvents(ctx: TenantContext, rawParams: unknown): Promise<Record<string, unknown>> {
  const parsed = SubscribeParams.safeParse(rawParams);
  if (!parsed.success) throw badParams(parsed.error);
  const p = parsed.data;
  if (!EVENT_NAMES.includes(p.name)) throw new EventsError(NOT_FOUND, `Unknown event type: ${p.name.slice(0, 60)}.`, { kind: "event" });
  if (p.delivery.mode !== "webhook") throw new EventsError(UNSUPPORTED, "events/subscribe is for webhook delivery only. Use events/poll for polling; push (events/stream) is not offered.", { feature: "delivery.mode", value: p.delivery.mode.slice(0, 20) });
  const urlProblem = checkCallbackUrl(p.delivery.url);
  if (urlProblem) throw new EventsError(INVALID_PARAMS, urlProblem);
  if (!isValidSecret(p.delivery.secret)) throw new EventsError(INVALID_PARAMS, "delivery.secret must be 'whsec_' followed by the base64 of 24 to 64 random bytes.");
  const start = p.cursor == null ? null : decodeCursor(p.cursor);
  if (p.cursor != null && !start) throw new EventsError(INVALID_PARAMS, "The cursor is not one this server issued.");

  const id = await subscriptionId(ctx, p.delivery.url, p.name);
  const stub = userStub(ctx);

  // Anti-flooding: before we deliver anything to this URL, the receiver must prove it wants our POSTs by echoing a
  // one-time nonce. Remembered per person and URL, so changing a subscription does not repeat the check.
  if (!(await stub.isUrlVerified(p.delivery.url))) {
    const challenge = crypto.randomUUID();
    const sent = await postWebhook(p.delivery.url, p.delivery.secret, id, `msg_verification_${crypto.randomUUID()}`, JSON.stringify({ type: "verification", challenge }));
    if (!sent.ok) throw new EventsError(CALLBACK_ENDPOINT_ERROR, "The callback URL could not be verified.", { reason: sent.error });
    let echoed = "";
    try {
      echoed = String((JSON.parse(sent.text) as { challenge?: unknown }).challenge ?? "");
    } catch {
      // not JSON: falls through to the mismatch below
    }
    if (!sameText(echoed, challenge)) throw new EventsError(CALLBACK_ENDPOINT_ERROR, "The callback URL did not echo the verification challenge.", { reason: "challenge_failed" });
    await stub.markUrlVerified(p.delivery.url);
  }

  // The server's grant is the truth: never longer than a day, never "no expiry".
  const ttl = Math.min(Math.max(p.ttlMs ?? DEFAULT_TTL_MS, MIN_TTL_MS), MAX_TTL_MS);
  const expiresAt = Date.now() + ttl;
  const saved = await stub.upsertSubscription({ id, name: p.name, url: p.delivery.url, secret: p.delivery.secret, expiresAt });
  if (!saved.ok) throw new EventsError(-32025, saved.problem, { limit: "subscriptions", max: 5 });
  await forTenant(ctx, (q) =>
    q(
      `INSERT INTO event_subscribers (org_id, user_id, sub_id, event_name, expires_at) VALUES ($1, $2, $3, $4, to_timestamp($5 / 1000.0))
       ON CONFLICT (org_id, user_id, sub_id) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
      [ctx.orgId, ctx.userId, id, p.name, expiresAt],
    ),
  );

  // Delivery starts NOW. A client that gave an older cursor catches up with events/poll, so tell it events were skipped.
  const fresh = await pollEvents(ctx, { name: p.name, cursor: null });
  const truncated = start !== null && BigInt(start.seq) < BigInt(decodeCursor(fresh.cursor!)!.seq);
  const status = await stub.subscriptionStatus(id);
  return {
    id,
    refreshBefore: new Date(expiresAt).toISOString(),
    cursor: p.cursor ?? fresh.cursor,
    truncated,
    deliveryStatus: { active: true, lastDeliveryAt: status?.lastDeliveryAt ?? null, lastError: status?.lastError ?? null },
  };
}

export async function unsubscribeEvents(ctx: TenantContext, rawParams: unknown): Promise<Record<string, never>> {
  const parsed = UnsubscribeParams.safeParse(rawParams);
  if (!parsed.success) throw badParams(parsed.error);
  const { name, delivery } = parsed.data;
  const id = await subscriptionId(ctx, delivery.url, name);
  // Looked up inside THIS person's own object: someone else's subscription to the same URL is a different id and a different object.
  const removed = await userStub(ctx).removeSubscription(id);
  if (!removed) throw new EventsError(NOT_FOUND, "No subscription like that.", { kind: "subscription" });
  await forTenant(ctx, (q) => q("DELETE FROM event_subscribers WHERE org_id = $1 AND user_id = $2 AND sub_id = $3", [ctx.orgId, ctx.userId, id]));
  return {};
}

export function listEvents() {
  return { events: EVENT_TYPES };
}

// ---- the queue consumer -------------------------------------------------------------------------------------

export const EventsMessage = z.object({ envelope: TenantEnvelope });

type Outcome = "dispatched" | "retry" | "dropped";

// Delivers the company's pending events. THROWS for trouble that may go away (Neon or D1 unreachable);
// RETURNS "retry" when a receiver failed in a way that may go away; the caller maps both to a queue retry.
export async function dispatchPending(body: unknown, attempts: number, db: D1Database = env.DB, queue: Pick<Queue, "send"> = env.ORDER_EVENTS): Promise<Outcome> {
  const parsed = EventsMessage.safeParse(body);
  if (!parsed.success) {
    console.error("events message dropped: bad shape");
    return "dropped";
  }
  const { orgId } = parsed.data.envelope;
  // The database comes from D1, never from the message.
  const routing = await routingFor(db, orgId);
  if (!routing) return "dropped";

  const { pending, roster } = await forTenant(routing, async (q) => ({
    pending: await q(
      `SELECT seq::text AS seq, event_id, name, occurred_at, data FROM events
       WHERE org_id = $1 AND dispatched_at IS NULL ORDER BY events.seq LIMIT $2`,
      [orgId, DISPATCH_BATCH],
    ),
    roster: await q("SELECT user_id, sub_id, event_name FROM event_subscribers WHERE org_id = $1 AND expires_at > now()", [orgId]),
  }));
  if (pending.length === 0) return "dispatched";

  // Delivery time authorization: a subscription is only as good as the membership behind it. Checked per person, now.
  const users = [...new Set(roster.map((r) => String(r.user_id)))];
  const gone: string[] = [];
  const allowed = new Set<string>();
  for (const userId of users) {
    const who = await resolveTenant(db, { sub: userId, [ORG_CLAIM]: orgId });
    if ("response" in who) gone.push(userId);
    else allowed.add(userId);
  }
  for (const userId of gone) {
    await userStub({ orgId, userId }).terminateSubscriptions();
    await forTenant(routing, (q) => q("DELETE FROM event_subscribers WHERE org_id = $1 AND user_id = $2", [orgId, userId]));
  }

  let retry = false;
  for (const row of pending) {
    const event = occurrence(row);
    const listeners = new Set(roster.filter((r) => r.event_name === event.name && allowed.has(String(r.user_id))).map((r) => String(r.user_id)));
    for (const userId of listeners) {
      const result = await userStub({ orgId, userId }).deliverEvent(event as Required<Occurrence>);
      if (result.retry) retry = true;
    }
  }
  if (retry && attempts < MAX_ATTEMPTS) return "retry";

  // Done (or out of tries: the events stay pollable, only the push is given up). Mark them, and tidy old rows.
  await forTenant(routing, async (q) => {
    await q("UPDATE events SET dispatched_at = now() WHERE org_id = $1 AND event_id = ANY($2::text[])", [orgId, pending.map((r) => String(r.event_id))]);
    await q("DELETE FROM events WHERE org_id = $1 AND occurred_at < now() - ($2::int * interval '1 day')", [orgId, RETENTION_DAYS]);
  });
  // A full page means there may be more waiting: ask for another round.
  if (pending.length === DISPATCH_BATCH) await queue.send({ envelope: parsed.data.envelope });
  return "dispatched";
}

export async function handleEventsQueue(batch: MessageBatch<unknown>, db: D1Database = env.DB): Promise<void> {
  for (const msg of batch.messages) {
    const started = Date.now();
    // Step 17: one log line per message, the same shape as the imports queue.
    const envelope = TenantEnvelope.safeParse((msg.body as { envelope?: unknown } | null)?.envelope);
    const org = envelope.success ? envelope.data.orgId : undefined;
    const log = (queue: string, result: string, error?: unknown) =>
      logEvent("queue_message", { queue, org, result, error_type: error ? errorLabel(error) : undefined, attempts: msg.attempts, duration_ms: Date.now() - started });
    // The dead-letter queue only means "pushing gave up". The events themselves are still in Neon for polling.
    if (isDeadLetterQueue(batch.queue)) {
      console.error("event delivery gave up", { attempts: msg.attempts });
      msg.ack();
      log("order-events-dlq", "gave_up");
      continue;
    }
    try {
      const outcome = await inSpan("queue process order-events", { "tenant.org_id": org, "messaging.attempts": msg.attempts }, () => dispatchPending(msg.body, msg.attempts, db));
      if (outcome === "retry") msg.retry({ delaySeconds: Math.min(60, 5 * 2 ** Math.max(0, msg.attempts - 1)) });
      else msg.ack();
      log("order-events", outcome);
    } catch (error) {
      const { name, code } = error as { name?: string; code?: string };
      console.error("events message failed, will retry", { name, code, attempts: msg.attempts });
      msg.retry({ delaySeconds: Math.min(60, 5 * 2 ** Math.max(0, msg.attempts - 1)) });
      log("order-events", "retry", error);
    }
  }
}
