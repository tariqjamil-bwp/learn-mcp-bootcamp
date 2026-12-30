// The SQL and ranking behind search by meaning, with NO Worker-only imports, so the retrieval
// quality script (scripts/eval-retrieval.mjs) runs the very same code the Worker runs.
// policy-search.ts adds the parts only the Worker has (the AI binding and forTenant).
//
// The company is guarded twice: our SQL filters on org_id = $1, and row-level security hides every
// other company's rows. Neither one alone is trusted.

// THE threshold: the lowest similarity (1 - cosine distance) a passage may have and still be
// returned. Below it the search abstains rather than offer the closest wrong passage.
// Tuned on the real bge-m3 run of the retrieval check (27 Dec 2026, evals/retrieval.json): every correct
// passage scored 0.624 or more and the two off-topic questions scored 0.471 or less, so 0.55 sits in
// the middle of that gap (0.5 was only 0.03 above the highest off-topic score). Only 12 questions:
// re-run the check whenever the policies or the model change.
export const POLICY_THRESHOLD = 0.55;
// Products are matched on short names. Real bge-m3 run (27 Dec 2026, 3 meaning queries and 2 off-topic ones):
// the right product's top score was 0.505 or more, the off-topic queries scored 0.412 or less, so 0.45 sits
// between them. Only 5 queries: re-run the check when products change.
export const PRODUCT_THRESHOLD = 0.45;
export const POLICY_LIMIT = 3;
export const PRODUCT_LIMIT = 5;

// $1 company, $2 the question's vector (as text, cast here), $3 how many.
// "<=>" is cosine distance (0 = same direction), so 1 - distance is the similarity.
export const POLICY_SEARCH_SQL = `
  SELECT d.document_id, d.title, p.line, p.content, 1 - (p.embedding <=> $2::vector) AS similarity
    FROM public.policy_passages p
    JOIN public.policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
   WHERE p.org_id = $1
   ORDER BY p.embedding <=> $2::vector
   LIMIT $3`;

// Products without an embedding (not loaded yet) are skipped.
export const FIND_PRODUCTS_SQL = `
  SELECT p.product_id::text AS id, p.name, c.name AS category, p.list_price AS price,
         1 - (p.description_embedding <=> $2::vector) AS similarity
    FROM public.products p
    JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
   WHERE p.org_id = $1 AND p.description_embedding IS NOT NULL
   ORDER BY p.description_embedding <=> $2::vector
   LIMIT $3`;

export const EMBEDDED_PRODUCTS_SQL = "SELECT count(*)::int AS n FROM public.products WHERE org_id = $1 AND description_embedding IS NOT NULL";

// An HNSW index covers every company, and the company filter is applied after the graph is walked,
// so a small company could get too few rows back and wrongly abstain. "Iterative scan" keeps
// walking until enough rows pass the filter. Set per transaction (the `true`), so it can never
// leak into another request on a pooled connection. Needs pgvector 0.8 (Neon has 0.8.7).
// "strict_order" keeps the results in exact distance order. (hnsw.max_scan_tuples, default 20,000, still bounds the walk.)
export const ITERATIVE_SCAN_SQL = "SELECT set_config('hnsw.iterative_scan', 'strict_order', true)";

// Runs one statement and returns its rows (the shape of forTenant's `q`).
export type Run = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

const round3 = (x: unknown) => Math.round(Number(x) * 1000) / 1000;

export type FoundPassage = { document: string; title: string; line: number; text: string; similarity: number };
export type FoundProduct = { id: string; name: string; category: string; price: string | number | null; similarity: number };

// `candidates` is every nearest passage before the threshold, for the tuning table ONLY:
// searchPolicy drops it, so the text of a below-threshold passage never reaches a tool result.
export async function searchPassages(run: Run, orgId: string, vectorText: string, threshold: number = POLICY_THRESHOLD) {
  await run(ITERATIVE_SCAN_SQL);
  const rows = await run(POLICY_SEARCH_SQL, [orgId, vectorText, POLICY_LIMIT]);
  const candidates: FoundPassage[] = rows.map((r) => ({
    document: String(r.document_id),
    title: String(r.title),
    line: Number(r.line),
    text: String(r.content),
    similarity: round3(r.similarity),
  }));
  // Each passage is judged on its own.
  const passages = candidates.filter((p) => p.similarity >= threshold);
  return { abstained: passages.length === 0, passages, candidates };
}

export async function searchProducts(run: Run, orgId: string, vectorText: string, threshold: number = PRODUCT_THRESHOLD) {
  await run(ITERATIVE_SCAN_SQL);
  const rows = await run(FIND_PRODUCTS_SQL, [orgId, vectorText, PRODUCT_LIMIT]);
  const candidates: FoundProduct[] = rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    category: String(r.category),
    price: (r.price as string | number | null) ?? null,
    similarity: round3(r.similarity),
  }));
  return { products: candidates.filter((p) => p.similarity >= threshold), candidates };
}
