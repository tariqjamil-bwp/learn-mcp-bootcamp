// Step 11: one Durable Object per signed-in person, named org:<orgId>:user:<userId>.
// It holds two small things that must be exact and can't wait for KV to catch up:
//   1. the draft order the person is building over several tool calls, and
//   2. a counter for the per-minute limit on write tools.
// The /mcp handler stays stateless: it only calls this object through userStub().
//
// Python picture: a dict of objects keyed by name, one asyncio.Lock per object, one small
// database file per object. All calls for one name run in ONE place, one after another, so two
// parallel calls can never both read an old count.
import { DurableObject, env } from "cloudflare:workers";
import { tenantObjectName, userObjectName } from "./tenant-names";
import type { TenantContext } from "./tenant";
import { type WebhookError, postWebhook } from "./webhook";

export const RATE_LIMIT = 20; // write calls per user per window
export const READ_RATE_LIMIT = 120; // read calls per user per window (step 16: a stuck loop or a scraper still has a ceiling)
export const WINDOW_MS = 60_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // an untouched draft is cleared after 24 hours
export const SUBMIT_LOCK_MS = 60_000; // how long a submit may hold the draft before the lock expires
export const MAX_LINES = 20; // same ceiling as create_order
export const MAX_QUANTITY = 1000;

export type DraftLine = { product: string; quantity: number };
export type Draft = { customerEmail: string | null; lines: DraftLine[] };
type StoredDraft = Draft & { touchedAt: number; submit: { token: string; until: number } | null };
type Window = { start: number; count: number };

export type LimitResult = { ok: true; remaining: number } | { ok: false; retryAfterSec: number };
export type DraftResult = { ok: true; draft: Draft } | { ok: false; problem: string };

export const MAX_SUBSCRIPTIONS = 5; // webhook subscriptions per person
const DELIVERED_KEEP = 200; // how many delivered event ids each subscription remembers (for duplicate checks)
const SUBS_KEY = "event_subs";
const VERIFIED_KEY = "event_verified_urls";
type SubState = {
  id: string;
  name: string;
  url: string;
  secret: string;
  expiresAt: number;
  delivered: string[];
  lastDeliveryAt: string | null;
  lastError: WebhookError | null;
  failedSince: string | null;
};

const DRAFT_KEY = "draft";
const WINDOW_KEY = "rl";
const READ_WINDOW_KEY = "rrl";
const USAGE_KEY = "usage";
const CHECKOUT_KEY = "checkout";
type CheckoutHold = { plan: string; url?: string; until: number };
export type CheckoutClaim = { state: "claimed" } | { state: "pending" } | { state: "existing"; url: string } | { state: "other_plan"; minutes: number };
type Usage = { period: string; used: number };
export type UsageResult = { ok: true; used: number; limit: number } | { ok: false; used: number; limit: number };

export class UserState extends DurableObject<Env> {
  // ---- rate limit --------------------------------------------------------------------------

  // Fixed one-minute window: {start, count}. No await between the read and the write except the
  // storage calls themselves, so no other call to this object can slip in between them.
  async checkLimit(): Promise<LimitResult> {
    const now = Date.now();
    let w = (await this.ctx.storage.get<Window>(WINDOW_KEY)) ?? { start: now, count: 0 };
    if (now - w.start >= WINDOW_MS) w = { start: now, count: 0 };
    if (w.count >= RATE_LIMIT) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) };
    }
    w.count += 1;
    await this.ctx.storage.put(WINDOW_KEY, w);
    return { ok: true, remaining: RATE_LIMIT - w.count };
  }

  // Step 16: the same fixed window for read tools, in its own counter so reading never uses up the write allowance.
  async checkReadLimit(): Promise<LimitResult> {
    const now = Date.now();
    let w = (await this.ctx.storage.get<Window>(READ_WINDOW_KEY)) ?? { start: now, count: 0 };
    if (now - w.start >= WINDOW_MS) w = { start: now, count: 0 };
    if (w.count >= READ_RATE_LIMIT) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) };
    }
    w.count += 1;
    await this.ctx.storage.put(READ_WINDOW_KEY, w);
    return { ok: true, remaining: READ_RATE_LIMIT - w.count };
  }

  // ---- company usage (step 20) -------------------------------------------------------------------
  // Used only on the object named org:<orgId> (companyStub below): how many "uses" the COMPANY has taken this month.
  // One object per company means one line of calls, so twenty calls at once are counted one by one and the limit holds.

  async charge(period: string, units: number, limit: number): Promise<UsageResult> {
    let u = (await this.ctx.storage.get<Usage>(USAGE_KEY)) ?? { period, used: 0 };
    if (u.period !== period) u = { period, used: 0 }; // a new month starts at zero
    if (u.used + units > limit) return { ok: false, used: u.used, limit };
    u.used += units;
    await this.ctx.storage.put(USAGE_KEY, u);
    return { ok: true, used: u.used, limit };
  }

  // Gives uses back (a call that was refused or failed). Never goes below zero, and never touches another month.
  async refund(period: string, units: number): Promise<void> {
    const u = await this.ctx.storage.get<Usage>(USAGE_KEY);
    if (!u || u.period !== period) return;
    u.used = Math.max(0, u.used - units);
    await this.ctx.storage.put(USAGE_KEY, u);
  }

  // A company may have ONE Stripe payment page open at a time. The claim is made here, in the company's own object, where calls
  // run one at a time, so two upgrade requests at the same moment cannot both get a page (a second paid page would bill twice).
  // A claim with no link yet lasts a minute (covers the Stripe call and a crash); once the link exists it lasts as long as the page (30 minutes).
  async checkoutClaim(plan: string, now: number, pendingMs: number): Promise<CheckoutClaim> {
    const c = await this.ctx.storage.get<CheckoutHold>(CHECKOUT_KEY);
    if (c && c.until > now) {
      if (c.plan === plan && c.url) return { state: "existing", url: c.url };
      if (c.plan === plan) return { state: "pending" };
      return { state: "other_plan", minutes: Math.max(1, Math.ceil((c.until - now) / 60000)) };
    }
    await this.ctx.storage.put(CHECKOUT_KEY, { plan, until: now + pendingMs });
    return { state: "claimed" };
  }

  async checkoutFinish(plan: string, url: string, until: number): Promise<void> {
    const c = await this.ctx.storage.get<CheckoutHold>(CHECKOUT_KEY);
    if (c && c.plan === plan) await this.ctx.storage.put(CHECKOUT_KEY, { plan, url, until });
  }

  async checkoutRelease(): Promise<void> {
    await this.ctx.storage.delete(CHECKOUT_KEY);
  }

  async usageThisMonth(period: string): Promise<number> {
    const u = await this.ctx.storage.get<Usage>(USAGE_KEY);
    return u && u.period === period ? u.used : 0;
  }

  // ---- draft order -------------------------------------------------------------------------

  // The draft as stored, or null when there is none or it has been untouched for 24 hours
  // (the alarm may not have run yet, so expiry is also checked on every read).
  private async load(now: number): Promise<StoredDraft | null> {
    const d = await this.ctx.storage.get<StoredDraft>(DRAFT_KEY);
    if (!d) return null;
    if (now - d.touchedAt >= DRAFT_TTL_MS) {
      await this.ctx.storage.delete(DRAFT_KEY);
      return null;
    }
    return d;
  }

  private static view(d: StoredDraft | null): Draft {
    return d ? { customerEmail: d.customerEmail, lines: d.lines.map((l) => ({ ...l })) } : { customerEmail: null, lines: [] };
  }

  // Saves the draft and moves the 24-hour alarm (setAlarm replaces the old one).
  private async save(d: StoredDraft, now: number): Promise<void> {
    d.touchedAt = now;
    await this.ctx.storage.put(DRAFT_KEY, d);
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
  }

  async getDraft(): Promise<Draft> {
    return UserState.view(await this.load(Date.now()));
  }

  async addToDraft(input: { product: string; quantity: number; customerEmail?: string }): Promise<DraftResult> {
    const now = Date.now();
    const d = (await this.load(now)) ?? { customerEmail: null, lines: [], touchedAt: now, submit: null };
    if (d.submit && d.submit.until > now) return { ok: false, problem: "The draft is being submitted right now. Wait a moment, then try again." };

    const key = input.product.toLowerCase();
    const line = d.lines.find((l) => l.product.toLowerCase() === key);
    if (line) {
      if (line.quantity + input.quantity > MAX_QUANTITY) {
        return { ok: false, problem: `${line.product} would reach ${line.quantity + input.quantity} units. The most per line is ${MAX_QUANTITY}. Nothing was changed.` };
      }
      line.quantity += input.quantity;
    } else {
      if (d.lines.length >= MAX_LINES) return { ok: false, problem: `The draft already has ${MAX_LINES} lines, the most an order can have. Submit it or clear it first.` };
      d.lines.push({ product: input.product, quantity: input.quantity });
    }
    if (input.customerEmail) d.customerEmail = input.customerEmail;
    await this.save(d, now);
    return { ok: true, draft: UserState.view(d) };
  }

  async clearDraft(): Promise<{ ok: true } | { ok: false; problem: string }> {
    const now = Date.now();
    const d = await this.load(now);
    if (d?.submit && d.submit.until > now) return { ok: false, problem: "The draft is being submitted right now. Wait a moment, then try again." };
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
    return { ok: true };
  }

  // Step 1 of submitting: check the draft is complete and LOCK it, so a second submit_draft that
  // arrives while the first is saving to Neon is refused instead of creating a second order.
  async beginSubmit(): Promise<{ ok: true; draft: Draft; token: string } | { ok: false; problem: string }> {
    const now = Date.now();
    const d = await this.load(now);
    if (!d || d.lines.length === 0) return { ok: false, problem: "The draft is empty. Use add_to_draft first." };
    if (!d.customerEmail) return { ok: false, problem: "The draft has no customer yet. Call add_to_draft again with `customer_email`." };
    if (d.submit && d.submit.until > now) return { ok: false, problem: "The draft is already being submitted. Wait a moment, then use view_draft to check." };
    const token = crypto.randomUUID();
    d.submit = { token, until: now + SUBMIT_LOCK_MS };
    await this.ctx.storage.put(DRAFT_KEY, d); // locks without moving touchedAt or the alarm
    return { ok: true, draft: UserState.view(d), token };
  }

  // Step 2a: the order is saved in Neon. Only now is the draft deleted.
  async finishSubmit(token: string): Promise<void> {
    const d = await this.ctx.storage.get<StoredDraft>(DRAFT_KEY);
    if (d?.submit?.token !== token) return;
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
  }

  // Step 2b: saving failed. Keep the draft and release the lock so the person can retry.
  async abortSubmit(token: string): Promise<void> {
    const d = await this.ctx.storage.get<StoredDraft>(DRAFT_KEY);
    if (!d || d.submit?.token !== token) return;
    d.submit = null;
    await this.ctx.storage.put(DRAFT_KEY, d);
  }

  // ---- event subscriptions (step 15) ------------------------------------------------------------
  // This person's webhook subscriptions to business events. The callback URL and the signing secret live
  // ONLY here, in this person's own object, so another person (or company) can never read or change them.
  // Neon keeps just a roster of who has a subscription (event_subscribers), so the queue consumer knows
  // which objects to wake. Same rule as the draft: the Worker is stateless, the state is here.

  async upsertSubscription(input: { id: string; name: string; url: string; secret: string; expiresAt: number }): Promise<{ ok: true } | { ok: false; problem: string }> {
    const subs = await this.loadSubs();
    if (!subs[input.id] && Object.keys(subs).length >= MAX_SUBSCRIPTIONS) {
      return { ok: false, problem: `You already have ${MAX_SUBSCRIPTIONS} event subscriptions, the most one person can have. Unsubscribe from one first.` };
    }
    const old = subs[input.id];
    // A refresh replaces the secret and the expiry and keeps the delivery history (and what was already delivered).
    subs[input.id] = { ...input, delivered: old?.delivered ?? [], lastDeliveryAt: old?.lastDeliveryAt ?? null, lastError: null, failedSince: null };
    await this.ctx.storage.put(SUBS_KEY, subs);
    return { ok: true };
  }

  async removeSubscription(id: string): Promise<boolean> {
    const subs = await this.loadSubs();
    if (!subs[id]) return false;
    delete subs[id];
    await this.ctx.storage.put(SUBS_KEY, subs);
    return true;
  }

  async subscriptionStatus(id: string): Promise<{ lastDeliveryAt: string | null; lastError: WebhookError | null; failedSince: string | null } | null> {
    const s = (await this.loadSubs())[id];
    return s ? { lastDeliveryAt: s.lastDeliveryAt, lastError: s.lastError, failedSince: s.failedSince } : null;
  }

  // Has this person already proved they own this callback URL? (The check is remembered per person and URL.)
  async isUrlVerified(url: string): Promise<boolean> {
    const v = (await this.ctx.storage.get<Record<string, number>>(VERIFIED_KEY)) ?? {};
    return typeof v[url] === "number";
  }

  async markUrlVerified(url: string): Promise<void> {
    const v = (await this.ctx.storage.get<Record<string, number>>(VERIFIED_KEY)) ?? {};
    v[url] = Date.now();
    await this.ctx.storage.put(VERIFIED_KEY, v);
  }

  // Sends one event to every live subscription of this person that asked for it. `retry` is true when a
  // delivery failed in a way that may go away (timeout, 5xx), so the queue should try the message again.
  // An event that was already delivered to a subscription is skipped, so a queue retry never sends it twice.
  async deliverEvent(event: { eventId: string; name: string; timestamp: string; data: Record<string, unknown>; cursor: string }): Promise<{ delivered: number; retry: boolean }> {
    const now = Date.now();
    const subs = await this.loadSubs();
    let delivered = 0;
    let retry = false;
    let changed = false;
    for (const sub of Object.values(subs)) {
      if (sub.expiresAt <= now) {
        delete subs[sub.id]; // a subscription the client did not refresh simply ends
        changed = true;
        continue;
      }
      if (sub.name !== event.name || sub.delivered.includes(event.eventId)) continue;
      // The message id is the same on every retry, so the receiver can drop a copy it already has.
      const result = await postWebhook(sub.url, sub.secret, sub.id, `msg_${event.eventId}`, JSON.stringify(event));
      changed = true;
      if (result.ok) {
        sub.delivered = [...sub.delivered, event.eventId].slice(-DELIVERED_KEEP);
        sub.lastDeliveryAt = new Date().toISOString();
        sub.lastError = null;
        sub.failedSince = null;
        delivered += 1;
      } else {
        sub.lastError = result.error;
        sub.failedSince ??= new Date().toISOString();
        if (result.retryable) retry = true;
      }
    }
    if (changed) await this.ctx.storage.put(SUBS_KEY, subs);
    return { delivered, retry };
  }

  // The person lost access. Tell each receiver (best effort) that the subscription is over, then forget them all.
  // Returns the ids so the caller can remove the roster rows.
  async terminateSubscriptions(): Promise<string[]> {
    const subs = await this.loadSubs();
    const body = JSON.stringify({ type: "terminated", error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } } });
    for (const sub of Object.values(subs)) await postWebhook(sub.url, sub.secret, sub.id, `msg_terminated_${crypto.randomUUID()}`, body);
    await this.ctx.storage.delete(SUBS_KEY);
    return Object.keys(subs);
  }

  private async loadSubs(): Promise<Record<string, SubState>> {
    return (await this.ctx.storage.get<Record<string, SubState>>(SUBS_KEY)) ?? {};
  }

  // ---- alarm -------------------------------------------------------------------------------

  // Cloudflare calls this when the alarm time arrives, waking the object if it was asleep.
  async alarm(): Promise<void> {
    const now = Date.now();
    const d = await this.ctx.storage.get<StoredDraft>(DRAFT_KEY);
    if (d && now - d.touchedAt >= DRAFT_TTL_MS) await this.ctx.storage.delete(DRAFT_KEY);
    const w = await this.ctx.storage.get<Window>(WINDOW_KEY);
    if (w && now - w.start >= WINDOW_MS) await this.ctx.storage.delete(WINDOW_KEY);
  }
}

// The one way tools reach a person's object. The name is built from the verified tenant context
// (company and user from the token), so a tool can't be pointed at someone else's object.
export function userStub(ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return env.USER_STATE.get(env.USER_STATE.idFromName(userObjectName(ctx)));
}

// Step 20: the company's usage counter: one object per company, named org:<orgId> (tenantObjectName).
export function companyStub(ctx: Pick<TenantContext, "orgId">): DurableObjectStub<UserState> {
  return env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName(ctx)));
}
