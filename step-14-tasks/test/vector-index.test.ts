// The HNSW index covers every company, so a SMALL company next to a LARGE one could get too few
// rows (the graph is walked first, the company filter comes after). This proves the problem is real
// on PGlite's pgvector (0.8.7, the same as Neon), and that the iterative scan the shared search code
// turns on fixes it. The planner is forced to use the index (enable_seqscan and enable_sort off):
// on a table this small it would otherwise pick a plain scan and hide the problem.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { POLICY_SEARCH_SQL, searchPassages } from "../src/search-core";

const DIMS = 1024;
const BIG = 1500;
let db: PGlite;

// The question points "up" (all ones). The big company's passages sit near it; the tiny company's
// alternate +1/-1, so they are far from it and the graph walk meets 40 big-company rows first.
const QUESTION = `[${Array.from({ length: DIMS }, () => 1).join(",")}]`;

// One search as the Worker's role with the company set, the way forTenant does it.
async function asCompany<T>(org: string, forceIndex: boolean, fn: (run: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>): Promise<T> {
  await db.exec("BEGIN");
  try {
    await db.exec("SET LOCAL ROLE stockroom_app");
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
    if (forceIndex) await db.exec("SET LOCAL enable_seqscan = off; SET LOCAL enable_sort = off;");
    return await fn(async (sql, params = []) => (await db.query<Record<string, unknown>>(sql, params)).rows);
  } finally {
    await db.exec("ROLLBACK");
  }
}

beforeAll(async () => {
  db = new PGlite({ extensions: { vector } });
  for (const file of readdirSync("db/migrations").sort()) await db.exec(readFileSync(`db/migrations/${file}`, "utf8"));
  await db.exec(`
    INSERT INTO policy_documents (org_id, document_id, title) VALUES ('big', 'doc', 'Big'), ('tiny', 'doc', 'Tiny');
    SELECT setseed(0.42);
    INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
      SELECT 'big', 'doc', n, 'big rule ' || n,
             (SELECT array_agg(1 + random() * 0.3 ORDER BY i) FROM generate_series(1, ${DIMS}) i WHERE n IS NOT NULL)::vector
        FROM generate_series(1, ${BIG}) n;
    INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
      SELECT 'tiny', 'doc', n, 'tiny rule ' || n,
             (SELECT array_agg(CASE WHEN i % 2 = 0 THEN 1 ELSE -1 END ORDER BY i) FROM generate_series(1, ${DIMS}) i WHERE n IS NOT NULL)::vector
        FROM generate_series(1, 3) n;
    ANALYZE policy_passages;
  `);
}, 120_000);

describe("small company next to a large one, with the HNSW index forced", () => {
  it("migration 0010 created the index", async () => {
    const { rows } = await db.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'policy_passages' AND indexdef LIKE '%hnsw%'");
    expect(rows.map((r) => r.indexname)).toContain("policy_passages_embedding_hnsw");
  });

  it("the plan really uses the HNSW index when forced", async () => {
    const plan = await asCompany("tiny", true, (run) => run(`EXPLAIN ${POLICY_SEARCH_SQL}`, ["tiny", QUESTION, 3]));
    expect(plan.map((r) => r["QUERY PLAN"]).join("\n")).toMatch(/policy_passages_embedding_hnsw/);
  });

  it("WITHOUT the iterative scan the tiny company gets too few rows (a wrong 'abstain')", async () => {
    const rows = await asCompany("tiny", true, (run) => run(POLICY_SEARCH_SQL, ["tiny", QUESTION, 3]));
    expect(rows.length).toBeLessThan(3);
  });

  it("WITH the iterative scan (what searchPassages does) the tiny company gets all its rows, in order", async () => {
    const result = await asCompany("tiny", true, (run) => searchPassages(run, "tiny", QUESTION, -1));
    expect(result.candidates).toHaveLength(3);
    const scores = result.candidates.map((c) => c.similarity);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it("the large company still gets its own 3, and never a tiny passage", async () => {
    const result = await asCompany("big", true, (run) => searchPassages(run, "big", QUESTION, -1));
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates.every((c) => c.text.startsWith("big rule"))).toBe(true);
  });

  it("the setting is transaction-local: a later transaction does not inherit it", async () => {
    await asCompany("tiny", true, (run) => searchPassages(run, "tiny", QUESTION, -1));
    const { rows } = await db.query<{ v: string }>("SELECT current_setting('hnsw.iterative_scan') AS v");
    expect(rows[0]!.v).toBe("off");
  });
});
