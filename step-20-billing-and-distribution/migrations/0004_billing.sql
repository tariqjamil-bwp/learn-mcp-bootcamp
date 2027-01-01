-- Migration 0004 (step 20): plans and payments. Lives in D1 next to membership and tier, because the plan is read
-- on EVERY request together with the person's role (src/index.ts), and a Stripe webhook has no signed-in person to
-- carry a company id. Stripe keys are never stored here; only Stripe's own ids (cs_..., cus_..., sub_..., evt_...).
-- Every table is keyed by the company id. The catalogue of plans (names, limits, prices) is code: src/billing.ts.

-- One row per company that has ever paid. No row = the free plan. `plan` is the plan the company has RIGHT NOW:
-- a cancelled subscription moves it back to 'free' (status 'canceled').
CREATE TABLE IF NOT EXISTS "company_billing" (
  "org_id"                 text PRIMARY KEY NOT NULL,
  "plan"                   text NOT NULL DEFAULT 'free' CHECK ("plan" IN ('free', 'pro', 'team')),
  "status"                 text NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'past_due', 'canceled')),
  "stripe_customer_id"     text,
  "stripe_subscription_id" text,
  -- Stripe's own timestamp (seconds) of the newest event applied. An older event never overwrites a newer one.
  "last_event_created"     integer NOT NULL DEFAULT 0,
  "updated_at"             text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "company_billing_subscription" ON "company_billing" ("stripe_subscription_id") WHERE "stripe_subscription_id" IS NOT NULL;

-- Written by the SERVER when an admin asks to upgrade: this Checkout session belongs to this company, was asked for by
-- this person, and buys this plan. The webhook finds the company HERE, never in anything Stripe or the client sends.
CREATE TABLE IF NOT EXISTS "billing_checkouts" (
  "session_id"   text PRIMARY KEY NOT NULL,
  "org_id"       text NOT NULL,
  "user_id"      text NOT NULL,
  "plan"         text NOT NULL CHECK ("plan" IN ('pro', 'team')),
  "created_at"   text NOT NULL,
  "completed_at" text
);
CREATE INDEX IF NOT EXISTS "billing_checkouts_org" ON "billing_checkouts" ("org_id", "created_at");

-- Every Stripe event we have seen, by Stripe's event id. The id is the PRIMARY KEY, so the same event can only ever be
-- recorded (and applied) once, even when Stripe delivers it twice at the same moment.
CREATE TABLE IF NOT EXISTS "billing_events" (
  "event_id"    text PRIMARY KEY NOT NULL,
  "org_id"      text,
  "type"        text NOT NULL,
  "created"     integer NOT NULL,
  "received_at" text NOT NULL
);
