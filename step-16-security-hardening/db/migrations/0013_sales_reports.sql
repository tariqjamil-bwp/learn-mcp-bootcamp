-- Migration 0013: year-end sales reports (step 13, Cloudflare Workflows).
-- reports  one row per report run: who started it, which year, how far it got, the finished summary,
--          and what happened to it (waiting for approval, published, refused, failed, expired).
-- The Workflow keeps its own durable state at Cloudflare; this table is what the tools read, and it is
-- the only copy of the report. report_id is also the name of the Workflow run (see tenant-names.ts).
-- Same row-level security as every other business table.
CREATE TABLE public.reports (
  org_id       text    NOT NULL CHECK (org_id <> ''),
  report_id    uuid    NOT NULL DEFAULT gen_random_uuid(),
  started_by   text    NOT NULL CHECK (started_by <> ''),
  report_year  integer NOT NULL CHECK (report_year BETWEEN 2000 AND 2100),
  -- running:           the Workflow is reading and adding up the orders.
  -- awaiting_approval: the numbers are saved; an admin has to approve before they are published.
  -- published:         approved, and the approver and the starter were still allowed at publish time.
  -- refused:           someone lost the right to start or approve while the run was waiting.
  -- failed:            the run could not finish (for example, too many orders for one report).
  -- expired:           nobody approved in time.
  status       text    NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'failed', 'expired')),
  -- A short fixed label of the step the run is on, for get_report_status.
  stage        text    NOT NULL DEFAULT 'queued',
  pages_total  integer NOT NULL DEFAULT 0 CHECK (pages_total >= 0),
  pages_done   integer NOT NULL DEFAULT 0 CHECK (pages_done >= 0),
  -- Totals by month, product and customer. Built by our own code from numbers, never from free text.
  summary      jsonb,
  -- A fixed sentence we wrote (never a copy of user input): why a run was refused, failed or expired.
  reason       text,
  approved_by  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, report_id)
);

CREATE INDEX reports_newest ON public.reports (org_id, created_at DESC);

-- Same grants as every business table (the matrix test relies on them). No tool deletes a report.
GRANT SELECT, INSERT, UPDATE, DELETE ON reports TO stockroom_app;

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON reports TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Row-level security does not apply to TRUNCATE (see 0007), so nobody keeps that right.
REVOKE TRUNCATE ON reports FROM PUBLIC, CURRENT_USER, stockroom_app;
