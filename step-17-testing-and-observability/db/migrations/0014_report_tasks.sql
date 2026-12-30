-- Migration 0014: year-end reports as MCP tasks (step 14).
-- Three changes to the reports table from step 13, no new table:
--   report_months  how many months the report covers, ending 31 December of report_year (12 = one year).
--                  More than 12 is a "long" report: the run pauses and asks the person to confirm the size.
--   orders_total   how many orders the plan step counted, so the confirmation can state the size.
--   status         two new words: needs_confirmation (paused for the person's answer) and cancelled.
-- Existing rows keep working: they are 12-month reports, and the old statuses are unchanged.
ALTER TABLE public.reports ADD COLUMN report_months integer NOT NULL DEFAULT 12 CHECK (report_months BETWEEN 1 AND 36);
ALTER TABLE public.reports ADD COLUMN orders_total  integer NOT NULL DEFAULT 0 CHECK (orders_total >= 0);

ALTER TABLE public.reports DROP CONSTRAINT reports_status_check;
ALTER TABLE public.reports ADD CONSTRAINT reports_status_check
  CHECK (status IN ('running', 'needs_confirmation', 'awaiting_approval', 'published', 'refused', 'failed', 'expired', 'cancelled'));
