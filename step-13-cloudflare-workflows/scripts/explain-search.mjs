// How does Postgres run the production policy search, with and without the HNSW index of 0010?
//   npm run explain:search
// No Neon needed: it builds PGlite databases (same pgvector 0.8.7 as Neon) from the real migrations,
// loads random passages, and prints EXPLAIN (ANALYZE, BUFFERS) of the exact SQL the Worker uses, as
// stockroom_app with the company set, BEFORE and AFTER migration 0010, at two sizes:
//   small = one company, 30 passages          large = 5 companies x 1,000 = 5,000 passages (asks as one of them)
// Times are PGlite (WebAssembly, one thread), so read the PLAN SHAPE and the sizes, not the milliseconds.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync, readdirSync } from "node:fs";
import { ITERATIVE_SCAN_SQL, POLICY_SEARCH_SQL } from "../src/search-core.ts";

const DIMS = 1024;
const migrationFiles = readdirSync("db/migrations").sort();
const indexFile = migrationFiles.find((f) => f.startsWith("0010"));
const question = `[${Array.from({ length: DIMS }, (_, i) => Math.sin(i * 0.7)).join(",")}]`;

async function explain(db, org) {
  await db.exec("BEGIN");
  try {
    await db.exec("SET LOCAL ROLE stockroom_app");
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
    await db.query(ITERATIVE_SCAN_SQL); // exactly as searchPassages does
    const { rows } = await db.query(`EXPLAIN (ANALYZE, BUFFERS) ${POLICY_SEARCH_SQL}`, [org, question, 3]);
    return rows.map((r) => r["QUERY PLAN"]);
  } finally {
    await db.exec("ROLLBACK");
  }
}

// The line that says HOW the rows are read.
const scanLine = (plan) =>
  plan.find((l) => /Index Scan using .*hnsw|Seq Scan on policy_passages|Index Scan using policy_passages_pkey|Bitmap Heap Scan on policy_passages/.test(l))?.trim() ?? "(not found)";

async function runSize(label, companies, perCompany) {
  const db = new PGlite({ extensions: { vector } });
  for (const file of migrationFiles) if (file !== indexFile) await db.exec(readFileSync(`db/migrations/${file}`, "utf8"));
  for (let c = 1; c <= companies; c++) {
    await db.exec(`INSERT INTO policy_documents (org_id, document_id, title) VALUES ('company-${c}', 'doc', 'Doc')`);
    await db.exec(`
      INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
        SELECT 'company-${c}', 'doc', n, 'rule ' || n,
               (SELECT array_agg(random() - 0.5 ORDER BY i) FROM generate_series(1, ${DIMS}) i WHERE n IS NOT NULL)::vector
          FROM generate_series(1, ${perCompany}) n`);
  }
  await db.exec("ANALYZE policy_passages");
  const rows = companies * perCompany;
  const out = [];
  for (const stage of ["BEFORE 0010 (no index)", "AFTER 0010 (HNSW index)"]) {
    if (stage.startsWith("AFTER")) {
      await db.exec(readFileSync(`db/migrations/${indexFile}`, "utf8"));
      await db.exec("ANALYZE policy_passages");
    }
    const plan = await explain(db, "company-1");
    console.log(`\n===== ${label}: ${rows} passages (${companies} compan${companies === 1 ? "y" : "ies"}), ${stage} =====`);
    console.log(plan.join("\n"));
    const time = plan.find((l) => l.startsWith("Execution Time"));
    out.push({ size: label, stage, plan: scanLine(plan), "execution time": time?.replace("Execution Time: ", "") });
  }
  const { rows: sz } = await db.query(
    "SELECT pg_table_size('public.policy_passages') AS tbl, (SELECT coalesce(sum(pg_relation_size(indexrelid)), 0) FROM pg_index WHERE indrelid = 'public.policy_passages'::regclass AND indexrelid::regclass::text LIKE '%hnsw%') AS hnsw",
  );
  const kb = (n) => Math.round(Number(n) / 1024);
  const sizes = { size: label, passages: rows, "table KB": kb(sz[0].tbl), "HNSW index KB": kb(sz[0].hnsw), "table KB per 1,000": Math.round(kb(sz[0].tbl) / (rows / 1000)), "index KB per 1,000": Math.round(kb(sz[0].hnsw) / (rows / 1000)) };
  await db.close();
  return { out, sizes };
}

const small = await runSize("small", 1, 30);
const large = await runSize("large", 5, 1000);
console.log("\n===== Summary: which plan, and how fast =====");
console.table([...small.out, ...large.out]);
console.log("Sizes (after the index exists):");
console.table([small.sizes, large.sizes]);
console.log("Note: on 30 rows the planner ignores the index (a scan of a tiny table is cheaper). Times come from PGlite, not Neon.");
