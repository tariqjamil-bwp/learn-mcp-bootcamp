-- Migration 0015: business events (step 15).
-- events               one row per thing that happened (an order was created, a monthly target was crossed).
--                      It is written in the SAME transaction as the order, so an event exists if and only if
--                      the order does (the "outbox" pattern). Poll clients and list_recent_events read it;
--                      the queue consumer reads the rows that are not dispatched yet and delivers them.
-- event_subscribers    who has a live webhook subscription. Only the roster: the callback URL and the secret
--                      stay in that person's UserState Durable Object, never in Neon.
-- Same forced row-level security as every other business table.
CREATE TABLE public.events (
  org_id        text        NOT NULL CHECK (org_id <> ''),
  -- seq orders events for the cursor. The insert takes a per-company lock first (see src/events.ts), so
  -- within one company a higher seq always means "committed later": a poller never skips an event.
  seq           bigint      GENERATED ALWAYS AS IDENTITY,
  event_id      text        NOT NULL CHECK (event_id <> ''),
  name          text        NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  -- Small payload: ids, totals and a customer NAME. Never an email, phone or address.
  data          jsonb       NOT NULL,
  caused_by     text        NOT NULL CHECK (caused_by <> ''),
  -- The same fact can be noticed twice (two orders cross the target at once): the second insert is ignored.
  dedupe_key    text        NOT NULL,
  dispatched_at timestamptz,
  PRIMARY KEY (org_id, event_id),
  UNIQUE (org_id, dedupe_key),
  UNIQUE (seq)
);
CREATE INDEX events_org_seq ON public.events (org_id, seq);
CREATE INDEX events_pending ON public.events (org_id, seq) WHERE dispatched_at IS NULL;

CREATE TABLE public.event_subscribers (
  org_id     text        NOT NULL CHECK (org_id <> ''),
  user_id    text        NOT NULL CHECK (user_id <> ''),
  sub_id     text        NOT NULL CHECK (sub_id <> ''),
  event_name text        NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, user_id, sub_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.events, public.event_subscribers TO stockroom_app;

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON public.events TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.event_subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_subscribers FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON public.event_subscribers TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Row-level security does not apply to TRUNCATE (see 0007), so nobody keeps that right.
REVOKE TRUNCATE ON public.events, public.event_subscribers FROM PUBLIC, CURRENT_USER, stockroom_app;
