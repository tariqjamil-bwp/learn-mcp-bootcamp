// Step 20: the billing attack tests. Stripe's webhook and the upgrade, proved against a real D1 (SQLite in workerd).
//   - the signature is the only credential: wrong, old, tampered or missing means no change
//   - the company is found in OUR record of the Checkout session, never in what Stripe's event or a client says
//   - the same event twice changes the plan once, even when both arrive at the same moment
//   - an older event cannot undo a newer one
//   - only an admin can start an upgrade, and only for their own company
/// <reference types="vite/client" />
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { planFor } from "../src/billing";
import { type CheckoutHold, StripeEvent, applyStripeEvent, handleStripeWebhook, startCheckout } from "../src/billing-store";
import { createCheckoutSession, isTestKey, safeEqual, signPayload, verifyStripeSignature } from "../src/stripe";
import { type TenantContext } from "../src/tenant";
import billingSchema from "../migrations/0004_billing.sql?raw";

const SECRET = "whsec_test_secret_for_tests_only";
const NOW = new Date("2026-12-31T12:00:00Z");
const nowSec = Math.floor(NOW.getTime() / 1000);
const db = () => env.DB;

beforeAll(async () => {
  await env.DB.exec(billingSchema.split("\n").filter((l) => !l.trim().startsWith("--")).join(" "));
});

let n = 0;
let A: string, B: string; // two companies
beforeEach(() => {
  n++;
  A = `compA${n}`;
  B = `compB${n}`;
});
const evt = (suffix: string) => `evt_${n}_${suffix}`;

async function checkoutFor(org: string, plan: "pro" | "team" = "pro", user = `admin-${org}`) {
  const session = `cs_test_${n}_${org}_${plan}_${Math.random().toString(36).slice(2, 8)}`;
  await db().prepare('INSERT INTO "billing_checkouts" ("session_id","org_id","user_id","plan","created_at") VALUES (?,?,?,?,?)').bind(session, org, user, plan, NOW.toISOString()).run();
  return session;
}
const completed = (id: string, session: string, created: number, extra: Record<string, unknown> = {}): StripeEvent => ({
  id, type: "checkout.session.completed", created, livemode: false,
  data: { object: { id: session, mode: "subscription", payment_status: "paid", customer: `cus_${id}`, subscription: `sub_${id}`, ...extra } },
});
const ended = (id: string, subscription: string, created: number, type = "customer.subscription.deleted", status = "canceled"): StripeEvent => ({ id, type, created, livemode: false, data: { object: { id: subscription, status } } });
const row = async (org: string) => db().prepare('SELECT * FROM "company_billing" WHERE "org_id" = ?').bind(org).first<Record<string, unknown>>();

async function post(body: string, header: string | null, secret: string | null = SECRET, method = "POST") {
  const headers: Record<string, string> = {};
  if (header !== null) headers["stripe-signature"] = header;
  return handleStripeWebhook(new Request("https://x.test/stripe/webhook", { method, headers, ...(method === "POST" ? { body } : {}) }), { db: db(), secret: secret ?? undefined, now: NOW });
}
async function signed(event: StripeEvent, at = nowSec, secret = SECRET) {
  const body = JSON.stringify(event);
  return { body, header: `t=${at},v1=${await signPayload(secret, at, body)}` };
}
const send = async (event: StripeEvent) => { const s = await signed(event); return post(s.body, s.header); };

// ---- the signature ------------------------------------------------------------------------------------------
describe("the signature is the only credential", () => {
  it("accepts a correct one, also when several v1 values are listed", async () => {
    const body = '{"id":"evt_1"}';
    const good = await signPayload(SECRET, nowSec, body);
    expect(await verifyStripeSignature(body, `t=${nowSec},v1=${good}`, SECRET, nowSec)).toBe(true);
    expect(await verifyStripeSignature(body, `t=${nowSec},v1=${"0".repeat(64)},v1=${good}`, SECRET, nowSec)).toBe(true);
  });

  it("refuses a wrong secret, a changed body, an old one, a future one, and every malformed header", async () => {
    const body = '{"id":"evt_1"}';
    const good = await signPayload(SECRET, nowSec, body);
    expect(await verifyStripeSignature(body, `t=${nowSec},v1=${await signPayload("whsec_other", nowSec, body)}`, SECRET, nowSec)).toBe(false);
    expect(await verifyStripeSignature(body + " ", `t=${nowSec},v1=${good}`, SECRET, nowSec)).toBe(false);
    const old = nowSec - 301;
    expect(await verifyStripeSignature(body, `t=${old},v1=${await signPayload(SECRET, old, body)}`, SECRET, nowSec)).toBe(false);
    const future = nowSec + 301;
    expect(await verifyStripeSignature(body, `t=${future},v1=${await signPayload(SECRET, future, body)}`, SECRET, nowSec)).toBe(false);
    // The timestamp is part of what is signed: an attacker cannot move an old signature to a fresh time.
    expect(await verifyStripeSignature(body, `t=${nowSec},v1=${await signPayload(SECRET, old, body)}`, SECRET, nowSec)).toBe(false);
    for (const bad of [null, "", "garbage", `v1=${good}`, `t=${nowSec}`, `t=abc,v1=${good}`, `t=${nowSec},v0=${good}`, `t=${nowSec},v1=`]) {
      expect(await verifyStripeSignature(body, bad, SECRET, nowSec), String(bad)).toBe(false);
    }
    expect(await verifyStripeSignature(body, `t=${nowSec},v1=${good}`, "", nowSec)).toBe(false);
  });

  it("matches Stripe's documented construction: HMAC-SHA256 of '<timestamp>.<body>' as lowercase hex", async () => {
    // Computed independently with Python's hmac module: hmac.new(b"whsec_test", b'1700000000.{"a":1}', sha256).hexdigest()
    expect(await signPayload("whsec_test", 1700000000, '{"a":1}')).toBe("38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789");
  });

  it("compares in constant time and still says no to different lengths", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });

  it("the endpoint answers 405 to a GET, 503 with no secret, 400 to a bad signature, 413 to a huge body, and changes nothing", async () => {
    const session = await checkoutFor(A);
    const s = await signed(completed(evt("a"), session, nowSec));
    expect((await post(s.body, s.header, SECRET, "GET")).status).toBe(405);
    expect((await post(s.body, s.header, null)).status).toBe(503);
    expect((await post(s.body, null)).status).toBe(400);
    expect((await post(s.body, `t=${nowSec},v1=${"0".repeat(64)}`)).status).toBe(400);
    expect((await post(s.body, (await signed(completed(evt("a"), session, nowSec), nowSec, "whsec_wrong")).header)).status).toBe(400);
    expect((await post("x".repeat(300_000), s.header)).status).toBe(413);
    expect(await row(A)).toBeNull();
    expect(await planFor(db(), A)).toBe("free");
  });

  it("a correctly signed body that is not an event is refused", async () => {
    const body = JSON.stringify({ hello: "world" });
    expect((await post(body, `t=${nowSec},v1=${await signPayload(SECRET, nowSec, body)}`)).status).toBe(400);
    expect((await post("not json", `t=${nowSec},v1=${await signPayload(SECRET, nowSec, "not json")}`)).status).toBe(400);
  });
});

// ---- the company comes from OUR record --------------------------------------------------------------------------
describe("a session recorded for company A can never change company B", () => {
  it("a paid session upgrades exactly the company that started it", async () => {
    const session = await checkoutFor(A, "pro");
    const r = await send(completed(evt("up"), session, nowSec));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ received: true, result: "applied" });
    expect(await planFor(db(), A)).toBe("pro");
    expect(await planFor(db(), B)).toBe("free");
    expect(await row(A)).toMatchObject({ plan: "pro", status: "active", stripe_subscription_id: `sub_${evt("up")}`, last_event_created: nowSec });
  });

  it("the plan comes from our record, not from the event: an event that claims 'team' still gives what was bought", async () => {
    const session = await checkoutFor(A, "pro");
    await send(completed(evt("claim"), session, nowSec, { metadata: { plan: "team" }, display_items: [{ plan: "team" }] }));
    expect(await planFor(db(), A)).toBe("pro");
  });

  it("metadata and client_reference_id that name company B change nothing for B", async () => {
    const session = await checkoutFor(A, "team");
    await send(completed(evt("meta"), session, nowSec, { metadata: { org_id: B, orgId: B, company: B }, client_reference_id: B }));
    expect(await planFor(db(), A)).toBe("team");
    expect(await planFor(db(), B)).toBe("free");
    expect(await row(B)).toBeNull();
  });

  it("a session this server never created changes nothing, and the answer is still 200 so Stripe stops retrying", async () => {
    const r = await send(completed(evt("ghost"), "cs_test_never_created_here", nowSec, { metadata: { org_id: A } }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ received: true, result: "ignored" });
    expect(await row(A)).toBeNull();
  });

  it("an unpaid session, a one-off payment and a session without an id change nothing", async () => {
    const session = await checkoutFor(A, "pro");
    expect(await applyStripeEvent(db(), completed(evt("unpaid"), session, nowSec, { payment_status: "unpaid" }), NOW)).toBe("ignored");
    expect(await applyStripeEvent(db(), completed(evt("oneoff"), session, nowSec, { mode: "payment" }), NOW)).toBe("ignored");
    expect(await applyStripeEvent(db(), { id: evt("noid"), type: "checkout.session.completed", created: nowSec, livemode: false, data: { object: { mode: "subscription", payment_status: "paid" } } }, NOW)).toBe("ignored");
    expect(await row(A)).toBeNull();
  });

  it("one Stripe subscription cannot be claimed by two companies", async () => {
    const sA = await checkoutFor(A, "pro");
    const sB = await checkoutFor(B, "pro");
    await applyStripeEvent(db(), completed(evt("one"), sA, nowSec, { subscription: "sub_shared" }), NOW);
    expect(await applyStripeEvent(db(), completed(evt("two"), sB, nowSec + 1, { subscription: "sub_shared" }), NOW)).toBe("conflict");
    expect(await planFor(db(), A)).toBe("pro");
    expect(await planFor(db(), B)).toBe("free");
  });

  it("two checkout pages that both get paid: the first subscription stays, the second is flagged (never silently swapped)", async () => {
    const first = await checkoutFor(A, "pro");
    const second = await checkoutFor(A, "team");
    expect(await applyStripeEvent(db(), completed(evt("p1"), first, nowSec, { subscription: "sub_first" }), NOW)).toBe("applied");
    expect(await applyStripeEvent(db(), completed(evt("p2"), second, nowSec + 5, { subscription: "sub_second" }), NOW)).toBe("conflict");
    expect(await row(A)).toMatchObject({ plan: "pro", stripe_subscription_id: "sub_first" });
    // After the first one is cancelled, a later purchase is welcome again.
    await applyStripeEvent(db(), ended(evt("p3"), "sub_first", nowSec + 10), NOW);
    const third = await checkoutFor(A, "team");
    expect(await applyStripeEvent(db(), completed(evt("p4"), third, nowSec + 20, { subscription: "sub_third" }), NOW)).toBe("applied");
    expect(await planFor(db(), A)).toBe("team");
  });

  it("a cancellation finds the company by the subscription WE stored, and leaves other companies alone", async () => {
    const sA = await checkoutFor(A, "pro");
    const sB = await checkoutFor(B, "pro");
    await applyStripeEvent(db(), completed(evt("a"), sA, nowSec, { subscription: "sub_A" }), NOW);
    await applyStripeEvent(db(), completed(evt("b"), sB, nowSec, { subscription: "sub_B" }), NOW);
    expect(await applyStripeEvent(db(), ended(evt("endA"), "sub_A", nowSec + 10), NOW)).toBe("applied");
    expect(await planFor(db(), A)).toBe("free");
    expect(await row(A)).toMatchObject({ status: "canceled" });
    expect(await planFor(db(), B)).toBe("pro");
    expect(await applyStripeEvent(db(), ended(evt("nobody"), "sub_unknown", nowSec + 10), NOW)).toBe("ignored");
  });
});

// ---- the same event twice, and events out of order --------------------------------------------------------------
describe("repeated and late events", () => {
  it("the same event delivered twice changes the plan once", async () => {
    const session = await checkoutFor(A, "pro");
    const event = completed(evt("dup"), session, nowSec);
    expect(await applyStripeEvent(db(), event, NOW)).toBe("applied");
    const before = await row(A);
    expect(await applyStripeEvent(db(), event, new Date(NOW.getTime() + 60_000))).toBe("duplicate");
    expect(await row(A)).toEqual(before); // not even updated_at moved
    expect((await db().prepare('SELECT count(*) AS n FROM "billing_events" WHERE "event_id" = ?').bind(event.id).first<{ n: number }>())!.n).toBe(1);
  });

  it("five copies of the same event arriving at the same moment still change it once", async () => {
    const session = await checkoutFor(A, "pro");
    const event = completed(evt("race"), session, nowSec);
    const results = await Promise.all(Array.from({ length: 5 }, () => applyStripeEvent(db(), event, NOW)));
    expect(results.filter((r) => r === "applied")).toHaveLength(1);
    expect(results.filter((r) => r === "duplicate")).toHaveLength(4);
    expect(await planFor(db(), A)).toBe("pro");
  });

  it("an older event arriving after a newer one does not undo it", async () => {
    const session = await checkoutFor(A, "pro");
    await applyStripeEvent(db(), completed(evt("buy"), session, nowSec), NOW);
    await applyStripeEvent(db(), ended(evt("cancel"), `sub_${evt("buy")}`, nowSec + 100), NOW); // newer: cancelled
    expect(await planFor(db(), A)).toBe("free");
    // The purchase event is delivered AGAIN late, but under a new event id and with its old timestamp: it must not revive the plan.
    const late = completed(evt("buylate"), session, nowSec);
    expect(await applyStripeEvent(db(), late, NOW)).toBe("stale");
    expect(await planFor(db(), A)).toBe("free");
    expect(await row(A)).toMatchObject({ last_event_created: nowSec + 100 });
  });

  it("a cancellation that arrives BEFORE the purchase it follows (reordered) is not allowed to downgrade a plan it never saw", async () => {
    const session = await checkoutFor(A, "pro");
    expect(await applyStripeEvent(db(), ended(evt("early-cancel"), "sub_not_yet", nowSec - 50), NOW)).toBe("ignored"); // no such subscription stored yet
    await applyStripeEvent(db(), completed(evt("buy2"), session, nowSec, { subscription: "sub_not_yet" }), NOW);
    expect(await planFor(db(), A)).toBe("pro");
  });

  it("a cancellation of an OLD subscription does not downgrade a newer one", async () => {
    const first = await checkoutFor(A, "pro");
    await applyStripeEvent(db(), completed(evt("first"), first, nowSec, { subscription: "sub_old" }), NOW);
    await applyStripeEvent(db(), ended(evt("first-end"), "sub_old", nowSec + 10), NOW);
    const second = await checkoutFor(A, "team");
    await applyStripeEvent(db(), completed(evt("second"), second, nowSec + 20, { subscription: "sub_new" }), NOW);
    expect(await planFor(db(), A)).toBe("team");
    // Stripe re-sends the old subscription's deletion later under a new event id: the plan stays.
    expect(await applyStripeEvent(db(), ended(evt("first-end-again"), "sub_old", nowSec + 30), NOW)).toBe("ignored");
    expect(await planFor(db(), A)).toBe("team");
  });

  it("past_due keeps the plan (a grace period) and marks it; unpaid and incomplete_expired fall back to Free", async () => {
    const session = await checkoutFor(A, "pro");
    await applyStripeEvent(db(), completed(evt("pd0"), session, nowSec, { subscription: "sub_pd" }), NOW);
    await applyStripeEvent(db(), ended(evt("pd1"), "sub_pd", nowSec + 1, "customer.subscription.updated", "past_due"), NOW);
    expect(await row(A)).toMatchObject({ plan: "pro", status: "past_due" });
    await applyStripeEvent(db(), ended(evt("pd2"), "sub_pd", nowSec + 2, "customer.subscription.updated", "active"), NOW);
    expect(await row(A)).toMatchObject({ plan: "pro", status: "active" });
    await applyStripeEvent(db(), ended(evt("pd3"), "sub_pd", nowSec + 3, "customer.subscription.updated", "unpaid"), NOW);
    expect(await row(A)).toMatchObject({ plan: "free", status: "canceled" });
  });

  it("an older subscription update arriving after a newer one is ignored too", async () => {
    const session = await checkoutFor(A, "pro");
    await applyStripeEvent(db(), completed(evt("so0"), session, nowSec, { subscription: "sub_so" }), NOW);
    await applyStripeEvent(db(), ended(evt("so1"), "sub_so", nowSec + 200, "customer.subscription.updated", "past_due"), NOW);
    expect(await applyStripeEvent(db(), ended(evt("so2"), "sub_so", nowSec + 150, "customer.subscription.updated", "active"), NOW)).toBe("stale");
    expect(await row(A)).toMatchObject({ plan: "pro", status: "past_due" });
    await applyStripeEvent(db(), ended(evt("so3"), "sub_so", nowSec + 300), NOW); // cancelled
    expect(await applyStripeEvent(db(), ended(evt("so4"), "sub_so", nowSec + 250, "customer.subscription.updated", "active"), NOW)).toBe("stale");
    expect(await row(A)).toMatchObject({ plan: "free", status: "canceled" });
  });

  it("an event type we do not use is remembered and changes nothing", async () => {
    const e: StripeEvent = { id: evt("other"), type: "invoice.created", created: nowSec, livemode: false, data: { object: { id: "in_1" } } };
    expect(await applyStripeEvent(db(), e, NOW)).toBe("ignored");
    expect(await row(A)).toBeNull();
    expect((await db().prepare('SELECT count(*) AS n FROM "billing_events" WHERE "event_id" = ?').bind(e.id).first<{ n: number }>())!.n).toBe(1);
  });

  it("the database refuses a plan name nobody offers", async () => {
    await expect(db().prepare('INSERT INTO "company_billing" ("org_id","plan","updated_at") VALUES (?,?,?)').bind(A, "enterprise", "x").run()).rejects.toThrow();
  });

  it("the whole path through the endpoint: signed upgrade, then signed cancellation", async () => {
    const session = await checkoutFor(A, "pro");
    expect((await send(completed(evt("e2e"), session, nowSec))).status).toBe(200);
    expect(await planFor(db(), A)).toBe("pro");
    expect((await send(ended(evt("e2eend"), `sub_${evt("e2e")}`, nowSec + 5))).status).toBe(200);
    expect(await planFor(db(), A)).toBe("free");
  });

  it("a database failure answers 500 so Stripe retries, and leaks nothing", async () => {
    const broken = { prepare: () => { throw new Error("db down: secret-detail"); }, batch: () => { throw new Error("db down"); } } as unknown as D1Database;
    const s = await signed(completed(evt("down"), "cs_x", nowSec));
    const r = await handleStripeWebhook(new Request("https://x.test/stripe/webhook", { method: "POST", headers: { "stripe-signature": s.header }, body: s.body }), { db: broken, secret: SECRET, now: NOW });
    expect(r.status).toBe(500);
    expect(await r.text()).not.toContain("secret-detail");
  });
});

// ---- starting an upgrade ----------------------------------------------------------------------------------------
const who = (org: string, role: "admin" | "member", user = `${role}-${org}`): TenantContext => ({ orgId: org, userId: user, role, tier: "shared", dbBinding: null, plan: "free" });
const stripeOk = (id = "cs_test_abc123") => vi.fn(async () => new Response(JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }), { status: 200 }));
// The older tests share one company (A), so they use a stand-in that always grants the claim. The real one-page-at-a-time rule is tested below with the real object.
const noHold: CheckoutHold = { claim: async () => ({ state: "claimed" }), finish: async () => undefined, release: async () => undefined };
const deps = (over: Record<string, unknown> = {}) => ({ db: db(), secretKey: "sk_test_0000000000000000", baseUrl: "https://learn-mcp-step-20.example.workers.dev", now: NOW, fetcher: stripeOk() as unknown as typeof fetch, hold: noHold, ...over });

describe("starting an upgrade", () => {
  it("a member who is not an admin is refused, and nothing is created or sent to Stripe", async () => {
    const fetcher = stripeOk();
    const r = await startCheckout(who(A, "member"), "pro", deps({ fetcher }));
    expect(r).toMatchObject({ ok: false });
    expect((r as { problem: string }).problem).toMatch(/only a company admin/);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await db().prepare('SELECT count(*) AS n FROM "billing_checkouts" WHERE "org_id" = ?').bind(A).first<{ n: number }>())!.n).toBe(0);
  });

  it("an admin gets a Stripe link, and the session is recorded against THEIR company, person and plan", async () => {
    const fetcher = stripeOk("cs_test_mine");
    const r = await startCheckout(who(A, "admin", "ana"), "team", deps({ fetcher }));
    expect(r).toEqual({ ok: true, sessionId: "cs_test_mine", url: "https://checkout.stripe.com/c/pay/cs_test_mine" });
    expect(await db().prepare('SELECT "org_id","user_id","plan" FROM "billing_checkouts" WHERE "session_id" = ?').bind("cs_test_mine").first()).toEqual({ org_id: A, user_id: "ana", plan: "team" });
    // What was sent to Stripe: a test key, the plan's price, our own return pages, and NOTHING that names the company.
    const [url, init] = (fetcher.mock.calls[0] as unknown as [string, RequestInit]);
    expect(url).toBe("https://api.stripe.com/v1/checkout/sessions");
    const sent = String(init.body);
    expect(sent).toContain("unit_amount%5D=9900");
    expect(sent).toContain("mode=subscription");
    expect(sent).toContain("success_url=https%3A%2F%2Flearn-mcp-step-20.example.workers.dev%2Fbilling%2Fsuccess");
    expect(sent).not.toContain(A);
    expect(sent).not.toContain("ana");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk_test_0000000000000000");
  });

  it("only 'pro' and 'team' can be bought, whatever is asked", async () => {
    for (const bad of ["free", "enterprise", "", undefined, null, 5, "PRO", "pro; DROP TABLE x"]) {
      const r = await startCheckout(who(A, "admin"), bad, deps());
      expect(r.ok, String(bad)).toBe(false);
    }
  });

  it("a company that already pays is not sold a second subscription", async () => {
    const s = await checkoutFor(A, "pro");
    await applyStripeEvent(db(), completed(evt("paid"), s, nowSec), NOW);
    const fetcher = stripeOk();
    const r = await startCheckout(who(A, "admin"), "team", deps({ fetcher }));
    expect(r.ok).toBe(false);
    expect((r as { problem: string }).problem).toMatch(/already on the pro plan/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("test mode only: a live key is refused before anything is sent, and a missing key says so", async () => {
    const fetcher = stripeOk();
    const live = await startCheckout(who(A, "admin"), "pro", deps({ fetcher, secretKey: "sk_live_00000000000000000000" }));
    expect((live as { problem: string }).problem).toMatch(/TEST mode/);
    expect(fetcher).not.toHaveBeenCalled();
    const missing = await startCheckout(who(A, "admin"), "pro", deps({ fetcher, secretKey: undefined }));
    expect((missing as { problem: string }).problem).toMatch(/not set up/);
    expect(isTestKey("sk_test_0000000000000000")).toBe(true);
    expect(isTestKey("rk_test_0000000000000000")).toBe(false);
    expect(isTestKey("sk_live_0000000000000000")).toBe(false);
  });

  it("Stripe being down records nothing and tells the user nothing was charged; its body is never shown", async () => {
    const down = vi.fn(async () => new Response("account acct_SECRET is broken", { status: 500 }));
    const r = await startCheckout(who(A, "admin"), "pro", deps({ fetcher: down }));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("acct_SECRET");
    expect((r as { problem: string }).problem).toMatch(/Nothing was charged/);
    expect((await db().prepare('SELECT count(*) AS n FROM "billing_checkouts" WHERE "org_id" = ?').bind(A).first<{ n: number }>())!.n).toBe(0);
  });

  it("only a checkout.stripe.com page is ever handed to the user", async () => {
    const evil = vi.fn(async () => new Response(JSON.stringify({ id: "cs_test_evil", url: "https://evil.example/pay" }), { status: 200 }));
    await expect(createCheckoutSession("pro", { secretKey: "sk_test_0000000000000000", baseUrl: "https://x", fetcher: evil as unknown as typeof fetch })).rejects.toThrow("bad_response");
    const javascript = vi.fn(async () => new Response(JSON.stringify({ id: "cs_test_js", url: "javascript:alert(1)" }), { status: 200 }));
    await expect(createCheckoutSession("pro", { secretKey: "sk_test_0000000000000000", baseUrl: "https://x", fetcher: javascript as unknown as typeof fetch })).rejects.toThrow("bad_response");
  });
});

// ---- the review round: same-second events, live-mode events, a missing subscription id, one payment page at a time ----------
describe("review fixes", () => {
  it("an event from Stripe's LIVE mode is remembered and ignored, and a payload without livemode is refused", async () => {
    const session = await checkoutFor(A, "pro");
    expect(await applyStripeEvent(db(), { ...completed(evt("lm1"), session, nowSec), livemode: true }, NOW)).toBe("ignored");
    expect(await row(A)).toBeNull();
    const noFlag = { ...completed(evt("lm2"), session, nowSec) } as Record<string, unknown>;
    delete noFlag.livemode;
    expect(StripeEvent.safeParse(noFlag).success).toBe(false);
  });

  it("a paid checkout without a real subscription id grants nothing (it could never be cancelled)", async () => {
    const session = await checkoutFor(A, "pro");
    expect(await applyStripeEvent(db(), completed(evt("nosub1"), session, nowSec, { subscription: undefined }), NOW)).toBe("ignored");
    expect(await applyStripeEvent(db(), completed(evt("nosub2"), session, nowSec, { subscription: "not-a-sub" }), NOW)).toBe("ignored");
    expect(await applyStripeEvent(db(), completed(evt("nosub3"), session, nowSec, { subscription: "sub_ drop table" }), NOW)).toBe("ignored");
    expect(await row(A)).toBeNull();
  });

  it("same-second tie: a cancellation and a payment sharing one second leave the company on Free, in either order", async () => {
    for (const order of ["end-first", "pay-first"] as const) {
      const org = `tie-${order}`;
      const key = evt(`tie${order === "end-first" ? "a" : "b"}`);
      const session = await checkoutFor(org, "pro");
      const pay = completed(`${key}p`, session, nowSec);
      const end = ended(`${key}e`, `sub_${key}p`, nowSec);
      if (order === "pay-first") {
        await applyStripeEvent(db(), pay, NOW);
        await applyStripeEvent(db(), end, NOW);
      } else {
        // The subscription must exist to be ended: first a payment one second earlier, then the same-second pair.
        await applyStripeEvent(db(), completed(`${key}q`, session, nowSec - 1, { subscription: `sub_${key}p` }), NOW);
        await applyStripeEvent(db(), end, NOW);
        await applyStripeEvent(db(), pay, NOW);
      }
      expect((await row(org))?.plan, order).toBe("free");
      expect(await planFor(db(), org), order).toBe("free");
    }
  });

  it("a cancelled subscription does not come back from a later non-cancel update of the same second", async () => {
    const session = await checkoutFor(A, "team");
    await applyStripeEvent(db(), completed(evt("stick1"), session, nowSec - 5), NOW);
    expect(await applyStripeEvent(db(), ended(evt("stick2"), `sub_${evt("stick1")}`, nowSec), NOW)).toBe("applied");
    await applyStripeEvent(db(), ended(evt("stick3"), `sub_${evt("stick1")}`, nowSec, "customer.subscription.updated", "active"), NOW);
    expect(await row(A)).toMatchObject({ plan: "free", status: "canceled" });
  });
});

describe("one payment page per company", () => {
  const seal = (org: string) => who(org, "admin", `boss-${org}`);

  it("ten upgrade requests at the same moment create exactly ONE Stripe page", { timeout: 30_000 }, async () => {
    const fetcher = stripeOk("cs_test_race1");
    const results = await Promise.all(Array.from({ length: 10 }, () => startCheckout(seal("one-page-race"), "pro", deps({ hold: undefined, fetcher: fetcher as unknown as typeof fetch }))));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.ok && r.sessionId).length).toBe(1);
    // The others were told to wait or were handed the same page: never a second one.
    for (const r of results) if (r.ok) expect(r.url).toContain("cs_test_race1");
    const rows = await db().prepare('SELECT COUNT(*) AS n FROM "billing_checkouts" WHERE "org_id" = ?').bind("one-page-race").first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });

  it("asking again for the same plan returns the same page, and a different plan is refused until it expires", async () => {
    const fetcher = stripeOk("cs_test_again");
    const f = fetcher as unknown as typeof fetch;
    const first = await startCheckout(seal("one-page-again"), "pro", deps({ hold: undefined, fetcher: f }));
    expect(first.ok).toBe(true);
    const again = await startCheckout(seal("one-page-again"), "pro", deps({ hold: undefined, fetcher: f }));
    expect(again).toMatchObject({ ok: true, url: expect.stringContaining("cs_test_again") });
    const other = await startCheckout(seal("one-page-again"), "team", deps({ hold: undefined, fetcher: f }));
    expect(other.ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    // 32 minutes later the page has expired on Stripe's side too, so a new one may be made.
    const later = await startCheckout(seal("one-page-again"), "team", deps({ hold: undefined, fetcher: stripeOk("cs_test_later") as unknown as typeof fetch, now: new Date(NOW.getTime() + 32 * 60_000) }));
    expect(later).toMatchObject({ ok: true, sessionId: "cs_test_later" });
  });

  it("a Stripe failure gives the claim back, so the company can try again at once", async () => {
    const down = vi.fn(async () => new Response("no", { status: 500 }));
    const failed = await startCheckout(seal("one-page-fail"), "pro", deps({ hold: undefined, fetcher: down as unknown as typeof fetch }));
    expect(failed.ok).toBe(false);
    const retry = await startCheckout(seal("one-page-fail"), "pro", deps({ hold: undefined, fetcher: stripeOk("cs_test_retry") as unknown as typeof fetch }));
    expect(retry).toMatchObject({ ok: true, sessionId: "cs_test_retry" });
  });

  it("two different companies never share a claim", async () => {
    const a = await startCheckout(seal("one-page-x"), "pro", deps({ hold: undefined, fetcher: stripeOk("cs_test_xa") as unknown as typeof fetch }));
    const b = await startCheckout(seal("one-page-y"), "pro", deps({ hold: undefined, fetcher: stripeOk("cs_test_yb") as unknown as typeof fetch }));
    expect(a).toMatchObject({ ok: true, sessionId: "cs_test_xa" });
    expect(b).toMatchObject({ ok: true, sessionId: "cs_test_yb" });
  });
});
