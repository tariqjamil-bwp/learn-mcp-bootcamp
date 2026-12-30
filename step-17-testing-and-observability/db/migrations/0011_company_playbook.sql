-- Migration 0011: each company's playbook text (step 10).
-- The company-playbook skill is built from this row. It holds PLAIN DATA typed by a company admin:
-- the server shows it to the model as quoted text, never as instructions (src/skills.ts).
-- The length limits live here too, so no code path can store a long text.
-- One row per company, same row-level security as every other business table.
CREATE TABLE company_playbook (
  org_id         text PRIMARY KEY,
  sales_targets  text NOT NULL DEFAULT '' CHECK (char_length(sales_targets) <= 600),
  product_terms  text NOT NULL DEFAULT '' CHECK (char_length(product_terms) <= 600),
  sign_off_steps text NOT NULL DEFAULT '' CHECK (char_length(sign_off_steps) <= 600),
  -- Goes up by one on every save. It is shown in the skill, so the skill's text (and its digest)
  -- changes, and a client that approved the old one asks the user again.
  version        integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by     text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON company_playbook TO stockroom_app;

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON company_playbook TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Row-level security does not apply to TRUNCATE (see 0007), so nobody keeps that right.
REVOKE TRUNCATE ON company_playbook FROM PUBLIC, CURRENT_USER, stockroom_app;
