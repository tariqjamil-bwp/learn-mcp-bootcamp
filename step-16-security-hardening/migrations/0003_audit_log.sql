-- Migration 0003 (step 16): the audit log. One row per tool call that changes something, is refused, or waits for a confirmation.
-- It lives in D1 next to the sign-in data. It holds ids and words only: never arguments, emails, tokens or secrets.
-- The server writes it; no tool lets a user read or change it. Read it with `wrangler d1 execute`.
CREATE TABLE IF NOT EXISTS "audit_log" (
  "id"      text PRIMARY KEY NOT NULL,
  "at"      text NOT NULL,
  "org_id"  text NOT NULL,
  "user_id" text NOT NULL,
  "tool"    text NOT NULL,
  "outcome" text NOT NULL CHECK ("outcome" IN ('ok', 'error', 'denied', 'needs_confirmation', 'rate_limited')),
  "ms"      integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "audit_log_org_at" ON "audit_log" ("org_id", "at");
