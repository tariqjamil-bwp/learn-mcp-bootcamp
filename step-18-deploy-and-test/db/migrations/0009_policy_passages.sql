-- Migration 0009: SEARCH BY MEANING (step 08)
-- Policy documents are split into one passage per rule; each passage keeps an embedding
-- (a list of 1,024 numbers from bge-m3) so we can find the passages closest in meaning to a question.
-- Same rules as every other business table: the company is in every key, and row-level
-- security keeps each company's passages apart inside the database itself.

-- pgvector adds the `vector` type and the distance operators (<=> is cosine distance).
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per document. `version` goes up each time an admin replaces the document.
CREATE TABLE policy_documents (
  org_id      text NOT NULL,
  document_id text NOT NULL,
  title       text NOT NULL,
  version     int NOT NULL DEFAULT 1,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule. document + line is what an answer cites.
-- vector(1024) must match the embedding model: a vector of another length is rejected.
-- The foreign key includes org_id, so a passage can never point at another company's document.
CREATE TABLE policy_passages (
  org_id      text NOT NULL,
  document_id text NOT NULL,
  line        int NOT NULL CHECK (line > 0),
  content     text NOT NULL,
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents ON DELETE CASCADE
);

-- Products found by meaning: an embedding of each product's description. Nullable, because
-- existing products have none until `npm run embed` fills it. products already has RLS (0007).
ALTER TABLE products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_app;

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON policy_documents TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY same_company ON policy_passages TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Row-level security does not apply to TRUNCATE (see 0007), so nobody keeps that right.
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC, CURRENT_USER, stockroom_app;
