// Step 20: the company's plan in D1, changed ONLY by a verified Stripe webhook (applyStripeEvent), and the Checkout
// sessions the server started (recordCheckout / startCheckout). Nothing here takes a company id from a client.
//
// Why D1 and not Neon: the plan is read on every request next to the person's role, and the webhook has no signed-in
// person to name a company. See migrations/0004_billing.sql.
import { z } from "zod";
import { type PlanId, isPaidPlan, isPlanId } from "./billing";
import { logEvent } from "./observe";
import { CHECKOUT_LIFETIME_MINUTES, StripeError, createCheckoutSession, verifyStripeSignature } from "./stripe";
import type { TenantContext } from "./tenant";
import { type CheckoutClaim, companyStub } from "./user-state";

// ---- starting a checkout (a tool call, so there IS a verified person and company) ----------------------------

export type CheckoutStart = { ok: true; sessionId: string | null; url: string } | { ok: false; problem: string };

// "One payment page open per company." The real one lives in the company's own Durable Object (atomic); tests can pass a stand-in.
export type CheckoutHold = {
  claim(plan: string, nowMs: number, pendingMs: number): Promise<CheckoutClaim>;
  finish(plan: string, url: string, untilMs: number): Promise<void>;
  release(): Promise<void>;
};
const companyHold = (ctx: Pick<TenantContext, "orgId">): CheckoutHold => ({
  claim: (plan, nowMs, pendingMs) => companyStub(ctx).checkoutClaim(plan, nowMs, pendingMs) as Promise<CheckoutClaim>,
  finish: (plan, url, untilMs) => companyStub(ctx).checkoutFinish(plan, url, untilMs),
  release: () => companyStub(ctx).checkoutRelease(),
});

export async function startCheckout(
  ctx: TenantContext,
  plan: unknown,
  deps: { db: D1Database; secretKey: string | undefined; baseUrl: string; fetcher?: typeof fetch; now?: Date; hold?: CheckoutHold },
): Promise<CheckoutStart> {
  // Only an owner or admin may spend the company's money. (The scope check is a second lock; the role is the first.)
  if (ctx.role !== "admin") return { ok: false, problem: "Forbidden: only a company admin can upgrade the plan. Ask an admin of your company. Nothing was changed." };
  if (!isPaidPlan(plan)) return { ok: false, problem: "Choose the plan 'pro' or 'team'." };
  const current = await deps.db.prepare('SELECT "plan" FROM "company_billing" WHERE "org_id" = ?').bind(ctx.orgId).first<{ plan: string }>();
  if (current && isPaidPlan(current.plan)) {
    // A second subscription would bill the company twice. Changing a paid plan needs Stripe's customer portal, which this step does not build.
    return { ok: false, problem: `This company is already on the ${current.plan} plan. To change or cancel a paid plan, use the Stripe customer portal (not part of this step). Nothing was changed.` };
  }
  if (!deps.secretKey) return { ok: false, problem: "Payments are not set up on this server yet (the Stripe key is missing). Nothing was changed." };
  // Only one payment page may be open per company. Claimed atomically BEFORE Stripe is called, so two requests at the same moment
  // cannot both get a page and both be paid.
  const hold = deps.hold ?? companyHold(ctx);
  const nowMs = (deps.now ?? new Date()).getTime();
  const claim = await hold.claim(plan, nowMs, 60_000);
  if (claim.state === "existing") return { ok: true, sessionId: null, url: claim.url }; // the same page again, not a second one
  if (claim.state === "pending") return { ok: false, problem: "A payment page for this company is being created right now. Try again in a few seconds. Nothing was charged." };
  if (claim.state === "other_plan") {
    return { ok: false, problem: `This company already has a payment page open for another plan. Finish it, or wait about ${claim.minutes} minute(s) for it to expire, then ask again. Nothing was charged.` };
  }
  try {
    const session = await createCheckoutSession(plan, { secretKey: deps.secretKey, baseUrl: deps.baseUrl, fetcher: deps.fetcher });
    // The server's own record: this session is for THIS company, asked by THIS person, buying THIS plan.
    await deps.db
      .prepare('INSERT INTO "billing_checkouts" ("session_id","org_id","user_id","plan","created_at") VALUES (?,?,?,?,?)')
      .bind(session.id, ctx.orgId, ctx.userId, plan, (deps.now ?? new Date()).toISOString())
      .run();
    await hold.finish(plan, session.url, nowMs + (CHECKOUT_LIFETIME_MINUTES - 1) * 60_000).catch(() => undefined); // best effort: the claim already lasts a minute
    return { ok: true, sessionId: session.id, url: session.url };
  } catch (error) {
    await hold.release().catch(() => undefined); // nothing was created, so the company may try again at once
    const code = error instanceof StripeError ? error.code : "error";
    console.error("checkout failed", { code });
    if (code === "not_test_key") return { ok: false, problem: "This server only takes Stripe TEST mode payments, and the configured key is not a test key. Nothing was changed." };
    return { ok: false, problem: "The Stripe payment page could not be created just now. Nothing was charged. Try again in a moment." };
  }
}

// ---- applying a webhook event ----------------------------------------------------------------------------------

export const StripeEvent = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9_]{3,100}$/),
  type: z.string().max(100),
  created: z.number().int().nonnegative(),
  livemode: z.boolean(), // Stripe always sends it; a payload without it is malformed
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});
export type StripeEvent = z.infer<typeof StripeEvent>;
export type ApplyResult = "applied" | "duplicate" | "stale" | "ignored" | "conflict";

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 && v.length <= 200 ? v : null);

// The conditions that make a change safe, written once in SQL so they run in the same transaction as the change:
//   - the event id is not recorded yet                 (the same event twice changes the plan once)
//   - no newer event was applied to this company       (an older event cannot undo a newer one)
//   - Stripe's clock has only whole seconds, so two different events can share one. Ties are settled in favour of ENDING:
//     a payment needs a strictly newer event than the last one, and a cancelled subscription never comes back from a non-cancel update.
const NOT_SEEN = 'NOT EXISTS (SELECT 1 FROM "billing_events" WHERE "event_id" = ?)';

export async function applyStripeEvent(db: D1Database, event: StripeEvent, now = new Date()): Promise<ApplyResult> {
  const stamp = now.toISOString();
  const o = event.data.object;
  const recordOnly = (orgId: string | null) =>
    db.prepare('INSERT OR IGNORE INTO "billing_events" ("event_id","org_id","type","created","received_at") VALUES (?,?,?,?,?)').bind(event.id, orgId, event.type, event.created, stamp);

  // This server only ever works with Stripe TEST mode. A live-mode event is remembered and ignored, whatever else it says.
  if (event.livemode) {
    await recordOnly(null).run();
    return "ignored";
  }

  // A payment finished. The company is found in OUR record of the session we created, never in metadata or client_reference_id.
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const sessionId = str(o.id);
    const paid = o.payment_status === "paid" || o.payment_status === "no_payment_required";
    // A paid plan needs a real subscription id: without it the plan could never be ended by a cancellation event.
    const subscriptionId = str(o.subscription);
    if (!sessionId || !sessionId.startsWith("cs_") || o.mode !== "subscription" || !paid || !subscriptionId || !/^sub_[A-Za-z0-9_]+$/.test(subscriptionId)) {
      await recordOnly(null).run();
      return "ignored";
    }
    const row = await db.prepare('SELECT "org_id", "plan" FROM "billing_checkouts" WHERE "session_id" = ?').bind(sessionId).first<{ org_id: string; plan: string }>();
    if (!row || !isPlanId(row.plan)) {
      await recordOnly(null).run(); // not a session this server created: nothing changes
      return "ignored";
    }
    try {
      const [change, seen] = await db.batch([
        db
          .prepare(
            `INSERT INTO "company_billing" ("org_id","plan","status","stripe_customer_id","stripe_subscription_id","last_event_created","updated_at")
             SELECT ?, ?, 'active', ?, ?, ?, ? WHERE ${NOT_SEEN}
             ON CONFLICT("org_id") DO UPDATE SET "plan" = excluded."plan", "status" = 'active', "stripe_customer_id" = excluded."stripe_customer_id",
               "stripe_subscription_id" = excluded."stripe_subscription_id", "last_event_created" = excluded."last_event_created", "updated_at" = excluded."updated_at"
             WHERE "company_billing"."last_event_created" < excluded."last_event_created"
               AND ("company_billing"."plan" = 'free' OR "company_billing"."status" = 'canceled' OR "company_billing"."stripe_subscription_id" = excluded."stripe_subscription_id")`,
          )
          .bind(row.org_id, row.plan, str(o.customer), str(o.subscription), event.created, stamp, event.id),
        recordOnly(row.org_id),
        db.prepare('UPDATE "billing_checkouts" SET "completed_at" = ? WHERE "session_id" = ? AND "completed_at" IS NULL').bind(stamp, sessionId),
      ]);
      if ((change?.meta.changes ?? 0) > 0) return "applied";
      if ((seen?.meta.changes ?? 0) === 0) return "duplicate";
      // Not applied and not a repeat: either an older event, or the company ALREADY has a paying subscription and this is a second one
      // (two checkout pages were opened and both paid). The first subscription stays; the second must be refunded by hand in Stripe.
      const current = await db.prepare('SELECT "plan","status","stripe_subscription_id" AS sub FROM "company_billing" WHERE "org_id" = ?').bind(row.org_id).first<{ plan: string; status: string; sub: string | null }>();
      if (current && current.plan !== "free" && current.status !== "canceled" && current.sub !== str(o.subscription)) {
        console.error("billing conflict: a second paid subscription for a company that already pays");
        return "conflict";
      }
      return "stale";
    } catch (error) {
      // The same Stripe subscription can belong to only one company (unique index). A second claim is refused, not retried forever.
      if (/UNIQUE/i.test(String((error as Error).message))) {
        console.error("billing conflict: subscription already belongs to another company");
        await recordOnly(row.org_id).run();
        return "conflict";
      }
      throw error;
    }
  }

  // A subscription ended (or went unpaid): back to the free plan. Found by the subscription id WE stored.
  if (event.type === "customer.subscription.deleted" || event.type === "customer.subscription.updated") {
    const subscriptionId = str(o.id);
    const status = str(o.status);
    if (!subscriptionId || !subscriptionId.startsWith("sub_")) {
      await recordOnly(null).run();
      return "ignored";
    }
    const ended = event.type === "customer.subscription.deleted" || status === "canceled" || status === "unpaid" || status === "incomplete_expired";
    let newStatus: "canceled" | "past_due" | "active";
    if (ended) newStatus = "canceled";
    else if (status === "past_due") newStatus = "past_due";
    else if (status === "active") newStatus = "active";
    else {
      await recordOnly(null).run();
      return "ignored";
    }
    const row = await db.prepare('SELECT "org_id" FROM "company_billing" WHERE "stripe_subscription_id" = ?').bind(subscriptionId).first<{ org_id: string }>();
    if (!row) {
      await recordOnly(null).run();
      return "ignored";
    }
    const [change, seen] = await db.batch([
      db
        .prepare(
          `UPDATE "company_billing" SET "plan" = CASE WHEN ? = 'canceled' THEN 'free' ELSE "plan" END, "status" = ?, "last_event_created" = ?, "updated_at" = ?
           WHERE "org_id" = ? AND "stripe_subscription_id" = ? AND "last_event_created" <= ? AND ${NOT_SEEN}
             AND ("status" <> 'canceled' OR ? = 'canceled')`,
        )
        .bind(newStatus, newStatus, event.created, stamp, row.org_id, subscriptionId, event.created, event.id, newStatus),
      recordOnly(row.org_id),
    ]);
    if ((change?.meta.changes ?? 0) > 0) return "applied";
    return (seen?.meta.changes ?? 0) === 0 ? "duplicate" : "stale";
  }

  await recordOnly(null).run(); // an event type we do not use: remember it so a redelivery is a no-op, change nothing
  return "ignored";
}

// ---- the webhook endpoint ---------------------------------------------------------------------------------------

const MAX_BODY_CHARS = 256 * 1024;

// POST /stripe/webhook. No sign-in: the SIGNATURE is the only credential. Answers 2xx when the event was understood
// (even if it changed nothing) so Stripe stops retrying; answers 5xx only for trouble that may pass, so Stripe retries.
export async function handleStripeWebhook(request: Request, deps: { db: D1Database; secret: string | undefined; now?: Date }): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
  if (!deps.secret) return new Response("Webhook is not set up", { status: 503 }); // fail closed: with no secret nothing can be verified
  // Refuse a huge body before reading it (the header can lie, so the length is checked again after).
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) return new Response("Too large", { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return new Response("Too large", { status: 413 });
  const nowSeconds = Math.floor((deps.now ?? new Date()).getTime() / 1000);
  if (!(await verifyStripeSignature(raw, request.headers.get("stripe-signature"), deps.secret, nowSeconds))) {
    logEvent("billing_webhook", { result: "bad_signature" });
    return new Response("Invalid signature", { status: 400 });
  }
  let event: StripeEvent;
  try {
    event = StripeEvent.parse(JSON.parse(raw));
  } catch {
    return new Response("Invalid event", { status: 400 });
  }
  try {
    const result = await applyStripeEvent(deps.db, event, deps.now);
    logEvent("billing_webhook", { type: event.type, result });
    return Response.json({ received: true, result });
  } catch (error) {
    console.error("billing webhook failed", { name: (error as { name?: string }).name });
    return new Response("Try again", { status: 500 });
  }
}
export type { PlanId };
