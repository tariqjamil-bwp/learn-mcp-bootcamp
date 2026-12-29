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
import { userObjectName } from "./tenant-names";
import type { TenantContext } from "./tenant";

export const RATE_LIMIT = 20; // write calls per user per window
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

const DRAFT_KEY = "draft";
const WINDOW_KEY = "rl";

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
