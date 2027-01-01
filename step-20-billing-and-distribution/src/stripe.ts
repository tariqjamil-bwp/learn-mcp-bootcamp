// Step 20: the only code that talks to Stripe, written with fetch and Web Crypto (no SDK), so every line can be read.
//   - createCheckoutSession: asks Stripe for a hosted payment page. The card is typed on Stripe's page, never in the chat.
//   - verifyStripeSignature: proves a webhook really came from Stripe (HMAC-SHA256 over "<timestamp>.<body>").
// Test mode only: a key that does not start with sk_test_ is refused, so this server cannot take real money by mistake.
import type { PlanId } from "./billing";
import { PLANS } from "./billing";

export const STRIPE_API = "https://api.stripe.com/v1";
export const CHECKOUT_LIFETIME_MINUTES = 31;
export const SIGNATURE_TOLERANCE_SECONDS = 300; // an event signed more than 5 minutes ago is refused (replay)

export const isTestKey = (key: string | undefined): key is string => typeof key === "string" && /^sk_test_[A-Za-z0-9_]{8,}$/.test(key);

// ---- webhook signature -------------------------------------------------------------------------------------------

const toHex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

// Compares two strings in time that does not depend on where they differ (a plain === leaks that through timing).
export function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function signPayload(secret: string, timestamp: number, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`)));
}

// The Stripe-Signature header looks like: t=1700000000,v1=<hex>,v1=<hex>,v0=<hex>. Only v1 counts.
// `payload` must be the RAW request body, byte for byte: parsing and re-printing the JSON would change the signature.
export async function verifyStripeSignature(payload: string, header: string | null, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!header || !secret) return false;
  let timestamp = NaN;
  const candidates: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s.trim());
    if (k === "t" && v && /^\d{1,12}$/.test(v)) timestamp = Number(v);
    else if (k === "v1" && v) candidates.push(v);
  }
  if (!Number.isFinite(timestamp) || candidates.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = await signPayload(secret, timestamp, payload);
  return candidates.some((c) => safeEqual(c, expected));
}

// ---- checkout ------------------------------------------------------------------------------------------------------

export type CheckoutSession = { id: string; url: string };

// Creates a subscription Checkout session for one plan. The price is written inline (price_data), so there is nothing to
// set up in the Stripe dashboard first. NOTHING identifying the company is sent to Stripe: our own table (billing_checkouts)
// is what ties the session to the company, so the webhook cannot be steered by anything the client or Stripe's metadata says.
export async function createCheckoutSession(plan: Exclude<PlanId, "free">, opts: { secretKey: string; baseUrl: string; fetcher?: typeof fetch }): Promise<CheckoutSession> {
  if (!isTestKey(opts.secretKey)) throw new StripeError("not_test_key");
  const p = PLANS[plan];
  const body = new URLSearchParams({
    mode: "subscription",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(p.priceCents),
    "line_items[0][price_data][recurring][interval]": "month",
    "line_items[0][price_data][product_data][name]": `Stockroom Sales ${p.name}`,
    success_url: `${opts.baseUrl}/billing/success`,
    cancel_url: `${opts.baseUrl}/billing/cancelled`,
    // The page dies with the server's one-open-page claim (31 minutes; Stripe's minimum is 30), so an old link cannot be paid later.
    expires_at: String(Math.floor(Date.now() / 1000) + CHECKOUT_LIFETIME_MINUTES * 60),
  });
  const res = await (opts.fetcher ?? fetch)(`${STRIPE_API}/checkout/sessions`, {
    method: "POST",
    headers: { authorization: `Bearer ${opts.secretKey}`, "content-type": "application/x-www-form-urlencoded", "idempotency-key": crypto.randomUUID() },
    body,
  });
  if (!res.ok) throw new StripeError(`stripe_${res.status}`);
  const json = (await res.json().catch(() => null)) as { id?: unknown; url?: unknown } | null;
  // Only an https page on Stripe is ever handed to the user.
  if (typeof json?.id !== "string" || !/^cs_/.test(json.id) || typeof json.url !== "string" || !/^https:\/\/checkout\.stripe\.com\//.test(json.url)) throw new StripeError("bad_response");
  return { id: json.id, url: json.url };
}

export class StripeError extends Error {
  constructor(public readonly code: string) {
    super(code); // a short label only: never Stripe's body, which could echo account details
  }
}
