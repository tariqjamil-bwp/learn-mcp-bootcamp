-- Migration 0012: bulk order imports (step 12).
-- imports     one row per import a person started: who, how many rows, and whether it was stopped.
-- import_rows one row per CSV row the consumer has finished (done or failed). The primary key
--             (org_id, import_id, row_no) is what makes a retried queue message safe: a row can be
--             recorded only once, so the same row can never create a second order.
-- Same row-level security as every other business table.
CREATE TABLE public.imports (
  org_id     text NOT NULL CHECK (org_id <> ''),
  import_id  uuid NOT NULL DEFAULT gen_random_uuid(),
  started_by text NOT NULL CHECK (started_by <> ''),
  total_rows integer NOT NULL CHECK (total_rows > 0),
  batches    integer NOT NULL CHECK (batches > 0),
  -- active: running or finished normally. refused: the user lost the right to import mid-way.
  -- failed: the rows could not be put on the queue.
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'refused', 'failed')),
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE public.import_rows (
  org_id    text    NOT NULL CHECK (org_id <> ''),
  import_id uuid    NOT NULL,
  row_no    integer NOT NULL CHECK (row_no > 0),
  status    text    NOT NULL CHECK (status IN ('done', 'failed')),
  -- A fixed sentence we wrote. Never a copy of what the CSV said: the model reads this back.
  reason    text,
  order_id  bigint,
  PRIMARY KEY (org_id, import_id, row_no),
  -- org_id is in the key, so a row of company A can only point at an import of company A.
  FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, import_id),
  FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON imports, import_rows TO stockroom_app;

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON imports TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON import_rows TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Row-level security does not apply to TRUNCATE (see 0007), so nobody keeps that right.
REVOKE TRUNCATE ON imports, import_rows FROM PUBLIC, CURRENT_USER, stockroom_app;
