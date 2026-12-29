// The ONE implementation of "replace a policy document and its passages". Both the
// add_policy_document tool (src/policy-admin.ts) and `npm run embed` (scripts/embed-load.mjs) use it,
// so the SQL is not written twice.
//
// It must run inside ONE tenant transaction (forTenant, or the script's own), with the company set.
// Every statement also filters by org_id itself.
import { toVectorText } from "./embed-core.ts"; // ".ts": the embed script runs this file directly in Node

// Runs one statement and returns its rows (the shape of forTenant's `q`).
export type Run = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

export type NewDocument = {
  id: string;
  title: string;
  passages: { line: number; content: string; vector: number[] }[];
};

export type ReplaceResult =
  | { ok: true; created: boolean; version: number; rules: number }
  | { ok: false; reason: "title_conflict"; existingTitle: string };

// Why the order of these statements matters (two admins uploading the same document at once):
//  1. The upsert comes FIRST. It locks the document's row (an UPDATE locks it; an INSERT of a key
//     that another transaction is inserting waits for that transaction). The lock is held until COMMIT.
//  2. Only then are the old passages deleted and the new ones inserted.
//  So the second upload waits at step 1 until the first one has committed, and then replaces it. The
//  passages of two uploads can never be mixed. If anything fails, ROLLBACK restores the old version.
export async function replaceDocument(
  run: Run,
  orgId: string,
  doc: NewDocument,
  updatedBy: string,
  // true (the tool): two DIFFERENT titles that make the same id are a collision, not a replacement.
  // false (the embed script): the file's own title may change, and replaces the old one.
  strictTitle: boolean,
): Promise<ReplaceResult> {
  const saved = await run(
    `INSERT INTO public.policy_documents (org_id, document_id, title, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, document_id)
     DO UPDATE SET title = EXCLUDED.title, version = public.policy_documents.version + 1,
                   updated_by = EXCLUDED.updated_by, updated_at = now()
     WHERE NOT $5::boolean OR public.policy_documents.title = EXCLUDED.title
     RETURNING version, (xmax = 0) AS created`,
    [orgId, doc.id, doc.title, updatedBy, strictTitle],
  );
  if (saved.length === 0) {
    // The id exists with a different title, and the DO UPDATE was refused.
    const [existing] = await run("SELECT title FROM public.policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, doc.id]);
    return { ok: false, reason: "title_conflict", existingTitle: String(existing?.title ?? "") };
  }

  await run("DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, doc.id]);
  // One statement for all rules (fewer round trips): three parallel arrays, unpacked by unnest.
  await run(
    `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
     SELECT $1, $2, x.line, x.content, x.embedding::vector
       FROM unnest($3::int[], $4::text[], $5::text[]) AS x(line, content, embedding)`,
    [orgId, doc.id, doc.passages.map((p) => p.line), doc.passages.map((p) => p.content), doc.passages.map((p) => toVectorText(p.vector))],
  );
  return { ok: true, created: Boolean(saved[0]!.created), version: Number(saved[0]!.version), rules: doc.passages.length };
}
