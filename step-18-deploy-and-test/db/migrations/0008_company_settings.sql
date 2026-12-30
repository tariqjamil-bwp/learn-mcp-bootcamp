-- Migration 0008: per-company settings (step 07).
-- One row per company, same row-level security as every other business table.
CREATE TABLE company_settings (
  org_id                  text PRIMARY KEY,
  currency                text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(12, 2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_by              text,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON company_settings TO stockroom_app;

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON company_settings TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Row-level security does not apply to TRUNCATE (see 0007), so nobody keeps that right.
REVOKE TRUNCATE ON company_settings FROM PUBLIC, CURRENT_USER, stockroom_app;
