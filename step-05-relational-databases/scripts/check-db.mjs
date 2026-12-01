// Checks the migrations and the tenant rules against a REAL Postgres, with no Neon account
// and no network: PGlite is Postgres compiled to WebAssembly, running in memory.
// Run with: npm run check:db
//
// It proves four things:
//  1. every migration runs cleanly on an empty database (like a fresh Neon branch);
//  2. the database itself refuses a row that points at another company's row;
//  3. every one of the ten questions, run for company A, returns none of company B's data
//     (and the other way round), and returns nothing for a company that does not exist;
//  4. describe_schema and compare_designs behave the same way.
import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { QUESTIONS, QUESTION_NAMES } from "../src/questions.ts";
import { SEED_STATEMENTS, checkOrgId } from "./seed-sql.mjs";
import { COLUMNS_SQL, COMPARE, COMPARE_TOPICS, CONSTRAINTS_SQL, COUNTS_SQL, FLAT_ANOMALIES } from "../src/sales-sql.ts";

const dir = new URL("../db/migrations/", import.meta.url);
const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;

for (const file of readdirSync(dir).sort()) {
  await db.exec(readFileSync(new URL(file, dir), "utf8"));
  console.log("applied", file);
}

// A second company with different data, to test against the demo company.
await db.exec(`
  INSERT INTO customers (org_id, name, email, city) VALUES ('rival', 'Rival Co', 'r@rival.example', 'Gwadar');
  INSERT INTO categories (org_id, name) VALUES ('rival', 'Secret Category');
  INSERT INTO products (org_id, category_id, name, list_price)
    SELECT 'rival', category_id, 'Secret Product', 999 FROM categories WHERE org_id = 'rival';
  INSERT INTO orders (org_id, order_no, customer_id, order_date)
    SELECT 'rival', 'R-1', customer_id, '2026-11-20' FROM customers WHERE org_id = 'rival';
  INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
    SELECT 'rival', o.order_id, p.product_id, 1, 999 FROM orders o JOIN products p ON p.org_id = o.org_id WHERE o.org_id = 'rival';
`);

// 2. The database refuses a link across companies.
await assert.rejects(
  db.exec(`INSERT INTO orders (org_id, order_no, customer_id, order_date)
           SELECT 'rival', 'R-2', customer_id, '2026-11-21' FROM customers WHERE org_id = 'demo' LIMIT 1`),
  /foreign key/i,
);
console.log("ok: a foreign key to another company's row is refused");

// 3. The ten questions.
const DEMO_ONLY = /Karachi Foods|Basmati|Grocery|Lahore/;
const RIVAL_ONLY = /Rival Co|Secret|Gwadar|R-1/;
for (const name of QUESTION_NAMES) {
  const sql = QUESTIONS[name].sql;
  const demo = JSON.stringify(await q(sql, ["demo", null, null, 5]));
  const rival = JSON.stringify(await q(sql, ["rival", null, null, 5]));
  const nobody = await q(sql, ["nobody", null, null, 5]);
  assert.doesNotMatch(demo, RIVAL_ONLY, `${name}: the demo company saw rival data`);
  assert.doesNotMatch(rival, DEMO_ONLY, `${name}: the rival company saw demo data`);
  assert.equal(nobody.length, 0, `${name}: an unknown company got rows`);
  console.log(`ok: ${name}`);
}

// 4. describe_schema and compare_designs.
assert.equal((await q(COLUMNS_SQL)).length > 0, true);
assert.equal((await q(CONSTRAINTS_SQL)).some((c) => c.type === "FOREIGN KEY"), true);
const counts = Object.fromEntries((await q(COUNTS_SQL, ["rival"])).map((r) => [r.table, r.rows]));
assert.deepEqual(counts, { customers: 1, categories: 1, products: 1, orders: 1, order_items: 1 });
for (const topic of COMPARE_TOPICS) {
  const rival = JSON.stringify(await q(COMPARE[topic].normalized, ["rival"]));
  assert.doesNotMatch(rival, DEMO_ONLY, `compare ${topic}: the rival company saw demo data`);
}
const total = Number((await q(COMPARE.total_revenue.normalized, ["demo"]))[0].revenue);
assert.equal(total, Number((await q(COMPARE.total_revenue.flat))[0].revenue), "1NF to 3NF changed the total revenue");
assert.equal((await q(FLAT_ANOMALIES.customersWithSeveralCities)).length, 1);
console.log("ok: describe_schema and compare_designs");
// 5. The seed script: copies demo into another company, twice, without leaking or duplicating.
assert.throws(() => checkOrgId("demo"));
assert.throws(() => checkOrgId("x'; DROP TABLE orders;--"));
checkOrgId("MyCompany123");
for (let run = 1; run <= 2; run++) {
  for (const sql of SEED_STATEMENTS) await q(sql, ["MyCompany123"]);
}
const demoCounts = JSON.stringify(await q(COUNTS_SQL, ["demo"]));
const myCounts = JSON.stringify(await q(COUNTS_SQL, ["MyCompany123"]));
assert.equal(myCounts, demoCounts, "the seeded company should have exactly the demo's rows (and no duplicates after two runs)");
const mine = await q("SELECT sum(quantity * unit_price)::float8 AS t FROM public.order_items WHERE org_id = $1", ["MyCompany123"]);
const demoTotal = await q("SELECT sum(quantity * unit_price)::float8 AS t FROM public.order_items WHERE org_id = 'demo'");
assert.equal(mine[0].t, demoTotal[0].t);
const rivalAfter = JSON.stringify(await q(COUNTS_SQL, ["rival"]));
assert.deepEqual(JSON.parse(rivalAfter).map((r) => r.rows), [1, 1, 1, 1, 1], "seeding must not touch other companies");
console.log("ok: seed copies the demo company, twice, without duplicates or leaks");
console.log("ALL CHECKS PASSED");
