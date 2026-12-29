-- Migration 0010: nearest-neighbour indexes for search by meaning (step 08)
--
-- Without an index, Postgres compares the question with EVERY passage of the company (it reads the
-- company's rows through the primary key, then sorts them by distance). That is exact, and for the
-- few dozen rules a company writes it is also fast: a sequential scan is the right plan up to a few
-- thousand rows, and the planner will keep choosing it while the table is small.
--
-- HNSW (a graph of "nearby" vectors) starts to matter when a table holds tens of thousands of
-- passages or more, for example many companies, or one that uploads whole manuals. The price is:
--   * the index is built from RAM and takes space (see scripts/explain-search.mjs for size per 1,000 rows),
--   * every upload (add_policy_document replaces a document's rows) also updates the graph,
--   * results become APPROXIMATE: the index may miss a true nearest neighbour.
--
-- IMPORTANT: one HNSW index covers ALL companies. The company filter (org_id = $1) is applied AFTER
-- the graph is searched, so a small company could get too few rows and wrongly "abstain". It is not
-- a leak (row-level security and our org_id filter still hold), but it is a wrong answer. The
-- search code therefore turns on pgvector's iterative scan for each search
-- (hnsw.iterative_scan = strict_order, in src/search-core.ts): the scan keeps going until it has
-- enough rows that pass the filter.
--
-- vector_cosine_ops matches the "<=>" operator the searches use. NULL embeddings are skipped
-- (products not embedded yet). Both columns are vector(1024), under HNSW's 2,000-dimension limit.
-- The default settings (m = 16, ef_construction = 64) are fine at this size; tune only with data.

CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
  ON public.policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw
  ON public.products USING hnsw (description_embedding vector_cosine_ops);
