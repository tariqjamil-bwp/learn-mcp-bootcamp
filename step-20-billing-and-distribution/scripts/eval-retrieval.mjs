// Retrieval quality check: "does search by meaning find the right rule, and does it admit when
// the policies say nothing?"   Run:  npm run eval:retrieval            (real model, your Cloudflare login)
//                                    EMBEDDER=test npm run eval:retrieval   (offline, for CI)
//
// No Neon needed. It builds a PGlite database from the REAL migrations, loads both sample policy sets as
// two companies with the SAME writer the add_policy_document tool and `npm run embed` use, then asks
// the questions in evals/retrieval.json through the SAME SQL and ranking the Worker uses
// (src/search-core.ts), as the stockroom_app role under row-level security, one company at a time.
// Every text is embedded ONCE and the vectors are reused.
//
// Exit codes: 0 = at or above the committed baseline for this embedder; 1 = below it;
//             2 = there is no baseline for this embedder yet (NOT a pass: record one, see below).
// Options:    --write-baseline   record this run's numbers as the baseline for this embedder
//                                (you review the change to evals/baseline.json before committing).
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { SEED_STATEMENTS } from "./seed-sql.mjs";
import { inTenantTransaction, loadCompany, readProducts } from "./embed-load.mjs";
import { chooseEmbedder, embedWith, toVectorText } from "../src/embed-core.ts";
import { productText, splitRules } from "../src/policy-text.ts";
import { POLICY_THRESHOLD, searchPassages, searchProducts } from "../src/search-core.ts";

// The hashed-word test embedder scores very differently from bge-m3, so it has its OWN threshold,
// kept here and never in the Worker (src/search-core.ts has the only threshold the Worker uses).
const TEST_THRESHOLD = 0.2;

const embedder = chooseEmbedder(process.env.EMBEDDER);
const threshold = embedder === "test" ? TEST_THRESHOLD : POLICY_THRESHOLD;
const spec = JSON.parse(readFileSync("evals/retrieval.json", "utf8"));
const baselineFile = "evals/baseline.json";
const baselines = JSON.parse(readFileSync(baselineFile, "utf8"));

// Two companies; each holds one sample policy set. (Ids are made up: this database is thrown away.)
const COMPANIES = { standard: "company-standard", strict: "company-strict" };
const POLICY_FILES = ["discounts.txt", "returns.txt", "credit-terms.txt"];
const documents = (set) =>
  POLICY_FILES.map((file) => {
    const { title, passages } = splitRules(readFileSync(`policies/${set}/${file}`, "utf8"));
    return { id: file.replace(".txt", ""), title, passages: passages.map((p) => ({ ...p })) };
  });

// ---- 1. a database with the real migrations and the demo products copied into both companies ----
const db = new PGlite({ extensions: { vector } });
for (const file of readdirSync("db/migrations").sort()) await db.exec(readFileSync(`db/migrations/${file}`, "utf8"));
const query = async (sql, params = []) => db.query(sql, params);
for (const org of Object.values(COMPANIES)) for (const sql of SEED_STATEMENTS) await query(sql, [org]);
const asApp = { switchRole: true }; // PGlite logs in as a superuser, so it steps down to the app role

// ---- 2. embed everything once ----
let proxy;
let ai;
if (embedder === "real") {
  const { getPlatformProxy } = await import("wrangler");
  proxy = await getPlatformProxy({ configPath: "wrangler.jsonc" });
  ai = proxy.env.AI;
}
try {
  const docsByCompany = { standard: documents("standard"), strict: documents("strict") };
  const products = await readProducts(query, COMPANIES.standard, asApp); // the same 13 in both companies
  const texts = [
    ...Object.values(docsByCompany).flatMap((docs) => docs.flatMap((d) => d.passages.map((p) => p.content))),
    ...products.map((p) => productText(p.name, p.category)),
    ...spec.questions.map((q) => q.question),
    ...spec.products.map((q) => q.query),
    ...spec.productMeaning.map((q) => q.query),
  ];
  const vectors = await embedWith(texts, embedder, ai);
  let next = 0;
  for (const docs of Object.values(docsByCompany)) for (const d of docs) for (const p of d.passages) p.vector = vectors[next++];
  const productVectors = products.map((p) => ({ id: p.id, vector: vectors[next++] }));
  const questionVectors = spec.questions.map(() => toVectorText(vectors[next++]));
  const productQueryVectors = spec.products.map(() => toVectorText(vectors[next++]));
  const meaningVectors = spec.productMeaning.map(() => toVectorText(vectors[next++]));

  // ---- 3. load both companies with the shared writer ----
  for (const [set, org] of Object.entries(COMPANIES)) await loadCompany(query, org, docsByCompany[set], productVectors, asApp);

  // ---- 4. ask every question the way the Worker does ----
  const rows = [];
  for (const [i, q] of spec.questions.entries()) {
    const org = COMPANIES[q.company];
    const result = await inTenantTransaction(
      query,
      org,
      () => searchPassages(async (sql, params) => (await query(sql, params)).rows, org, questionVectors[i], threshold),
      asApp,
    );
    const abstainExpected = q.expect === "abstain";
    const rank = abstainExpected ? 0 : result.candidates.findIndex((c) => c.document === q.expect.document && c.line === q.expect.line) + 1;
    rows.push({
      id: q.id, company: q.company, question: q.question, expect: q.expect, abstainExpected, candidates: result.candidates,
      abstained: result.abstained, rank, expectedScore: rank ? result.candidates[rank - 1].similarity : null,
      top: result.candidates[0],
      found: !abstainExpected && rank > 0 && result.candidates[rank - 1].similarity >= threshold,
    });
  }
  const answerable = rows.filter((r) => !r.abstainExpected);
  const offTopic = rows.filter((r) => r.abstainExpected);

  console.log(`\nEmbedder: ${embedder}   threshold used: ${threshold}${embedder === "test" ? " (the test embedder's own, from this script)" : " (POLICY_THRESHOLD in src/search-core.ts)"}\n`);
  console.table(
    rows.map((r) => ({
      id: r.id,
      company: r.company,
      expected: r.abstainExpected ? "abstain" : `${r.expect.document} #${r.expect.line}`,
      result: r.abstainExpected ? (r.abstained ? "abstained (right)" : "ANSWERED (wrong)") : r.found ? "found" : r.abstained ? "ABSTAINED (wrong)" : "WRONG passage",
      rank: r.abstainExpected ? "-" : r.rank || "not in top 3",
      "top score": r.top?.similarity,
      "top passage": r.top ? `${r.top.document} #${r.top.line}` : "-",
    })),
  );

  const foundCount = answerable.filter((r) => r.found).length;
  const abstainOk = offTopic.filter((r) => r.abstained).length;
  const wrongAbstain = answerable.filter((r) => r.abstained).length;
  console.log(`Found in top 3: ${foundCount} of ${answerable.length}`);
  console.log(`Correct abstentions: ${abstainOk} of ${offTopic.length}`);
  console.log(`Answerable questions wrongly abstained on: ${wrongAbstain} of ${answerable.length}`);

  // ---- 5. the threshold table ----
  const best = (r) => r.candidates[0]?.similarity ?? 0;
  const table = [];
  for (let t = 0.3; t <= 0.8001; t += 0.05) {
    const th = Math.round(t * 100) / 100;
    table.push({
      threshold: th,
      "found in top 3": `${answerable.filter((r) => r.candidates.some((c) => c.document === r.expect.document && c.line === r.expect.line && c.similarity >= th)).length} / ${answerable.length}`,
      "correct abstentions": `${offTopic.filter((r) => best(r) < th).length} / ${offTopic.length}`,
      "wrongly abstained": `${answerable.filter((r) => best(r) < th).length} / ${answerable.length}`,
    });
  }
  console.log("\nThreshold table (same candidates, different cut-off):");
  console.table(table);
  const lowestCorrect = Math.min(...answerable.filter((r) => r.expectedScore !== null).map((r) => r.expectedScore));
  const highestOff = Math.max(...offTopic.map(best));
  console.log(`Lowest score of a correct passage: ${lowestCorrect}   Highest off-topic score: ${highestOff}`);
  console.log(
    lowestCorrect > highestOff
      ? `A threshold between ${highestOff} and ${lowestCorrect} separates them on this set.`
      : "No single threshold separates them on this set: the lowest correct score is not above the highest off-topic score.",
  );

  // ---- 6. product codes: search by words (Postgres full-text) against search by meaning ----
  // The seeded products have NO codes or SKUs, only names with sizes ("Sugar 1kg"), so those sizes are
  // the closest real identifiers. Both searches run as the app role, for the standard company.
  const org = COMPANIES.standard;
  const productRows = [];
  for (const [i, q] of spec.products.entries()) {
    const words = await inTenantTransaction(
      query,
      org,
      async () =>
        (await query(
          "SELECT name FROM public.products WHERE org_id = $1 AND to_tsvector('simple', name) @@ plainto_tsquery('simple', $2) ORDER BY name",
          [org, q.query],
        )).rows.map((r) => r.name),
      asApp,
    );
    const meaning = await inTenantTransaction(
      query,
      org,
      () => searchProducts(async (sql, params) => (await query(sql, params)).rows, org, productQueryVectors[i], 0),
      asApp,
    );
    const names = meaning.candidates.map((c) => c.name);
    productRows.push({
      query: q.query,
      expected: q.expect.join(", "),
      "words (full-text)": `${q.expect.filter((n) => words.includes(n)).length}/${q.expect.length} found, ${words.length} returned`,
      "meaning (top 5)": `${q.expect.filter((n) => names.includes(n)).length}/${q.expect.length} found, best: ${meaning.candidates[0]?.name} (${meaning.candidates[0]?.similarity})`,
    });
  }
  console.log("\nProduct identifiers (the seeded products have no codes; sizes in the names are the closest real ones):");
  console.table(productRows);

  // ---- 6b. product searches by MEANING with no shared words, and off-topic ones ----
  // For tuning PRODUCT_THRESHOLD only: NOT part of the baseline and never changes the exit code.
  // The real question is whether the right products score clearly above the off-topic ones.
  const meaningRows = [];
  for (const [i, q] of spec.productMeaning.entries()) {
    const found = await inTenantTransaction(
      query,
      org,
      () => searchProducts(async (sql, params) => (await query(sql, params)).rows, org, meaningVectors[i], 0),
      asApp,
    );
    const rank = q.expect ? found.candidates.findIndex((c) => c.name === q.expect) + 1 : 0;
    meaningRows.push({
      query: q.query,
      expected: q.expect ?? "(nothing: off-topic)",
      "top product": found.candidates[0]?.name,
      "top score": found.candidates[0]?.similarity,
      "expected rank": q.expect ? rank || "not in top 5" : "-",
    });
  }
  console.log("\nProduct search by meaning, no shared words (for tuning PRODUCT_THRESHOLD, not in the baseline):");
  console.table(meaningRows);
  const rightScores = meaningRows.filter((r) => r["expected rank"] === 1).map((r) => r["top score"]);
  const offScores = spec.productMeaning.flatMap((q, i) => (q.expect ? [] : [meaningRows[i]["top score"]]));
  console.log(
    `Lowest correct top score: ${rightScores.length ? Math.min(...rightScores) : "n/a"}   Highest off-topic top score: ${offScores.length ? Math.max(...offScores) : "n/a"}   (PRODUCT_THRESHOLD is now 0.2)`,
  );

  // ---- 7. compare with the committed baseline ----
  const mine = { found: foundCount, abstain: abstainOk };
  console.log("");
  if (process.argv.includes("--write-baseline")) {
    baselines[embedder] = { ...mine, threshold, recorded: new Date().toISOString().slice(0, 10) };
    writeFileSync(baselineFile, JSON.stringify(baselines, null, 2) + "\n");
    console.log(`Baseline for "${embedder}" written to ${baselineFile}. Review the change before you commit it.`);
  } else if (!baselines[embedder]) {
    console.log(`NOT PASSED: there is no baseline for the "${embedder}" embedder in ${baselineFile} yet.`);
    console.log(`Read the numbers above. If you accept them, record them with:  ${embedder === "real" ? "npm run eval:retrieval -- --write-baseline" : "EMBEDDER=test npm run eval:retrieval -- --write-baseline"}`);
    process.exitCode = 2;
  } else {
    const base = baselines[embedder];
    const problems = [];
    if (mine.found < base.found) problems.push(`found in top 3 fell: ${mine.found} < baseline ${base.found}`);
    if (mine.abstain < base.abstain) problems.push(`correct abstentions fell: ${mine.abstain} < baseline ${base.abstain}`);
    if (problems.length) {
      console.log(`FAILED against the "${embedder}" baseline: ${problems.join("; ")}.`);
      process.exitCode = 1;
    } else {
      console.log(`OK against the "${embedder}" baseline (found ${mine.found} >= ${base.found}, abstentions ${mine.abstain} >= ${base.abstain}).`);
    }
  }
} catch (error) {
  console.error("Retrieval check could not run:", error.message);
  process.exitCode = 1;
} finally {
  await proxy?.dispose();
}
