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
import { vector } from "@electric-sql/pglite-pgvector";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { QUESTIONS, QUESTION_NAMES } from "../src/questions.ts";
import { SEED_STATEMENTS, checkOrgId } from "./seed-sql.mjs";
import { loadCompany, readProducts } from "./embed-load.mjs";
import { embedWith, testEmbedText } from "../src/embed-core.ts";
import { productText, splitRules } from "../src/policy-text.ts";
import { COLUMNS_SQL, COMPARE, COMPARE_TOPICS, CONSTRAINTS_SQL, COUNTS_SQL, CREATE_ORDER_SQL, FLAT_ANOMALIES, LIST_ORDERS_SQL, SUMMARY_TOTALS_SQL } from "../src/sales-sql.ts";

const dir = new URL("../db/migrations/", import.meta.url);
// The vector extension is a separate PGlite package; migration 0009 turns it on with CREATE EXTENSION.
const db = new PGlite({ extensions: { vector } });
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
// 6. list_orders paging and filters, and the summary totals, against real rows.
const ordersParams = (org, over = {}) => {
  const a = { from: null, to: null, cust: null, prod: null, cDate: null, cId: null, lim: 4, ...over };
  return [org, a.from, a.to, a.cust, a.prod, a.cDate, a.cId, a.lim];
};
const allOrders = await q("SELECT count(*)::int AS n FROM public.orders WHERE org_id = 'demo'");
const seen = [];
let cursor = { cDate: null, cId: null };
for (let page = 0; page < 100; page++) {
  const rows = await q(LIST_ORDERS_SQL, ordersParams("demo", cursor));
  if (rows.length === 0) break;
  seen.push(...rows.map((r) => r.order_id));
  const last = rows[rows.length - 1];
  cursor = { cDate: last.order_date, cId: last.order_id };
}
assert.equal(seen.length, allOrders[0].n, "paging must visit every order exactly once");
assert.equal(new Set(seen).size, seen.length, "paging must never repeat an order");
const rivalPage = JSON.stringify(await q(LIST_ORDERS_SQL, ordersParams("rival")));
assert.doesNotMatch(rivalPage, DEMO_ONLY, "list_orders: the rival company saw demo data");
assert.doesNotMatch(JSON.stringify(await q(LIST_ORDERS_SQL, ordersParams("demo", { lim: 50 }))), RIVAL_ONLY, "list_orders: the demo company saw rival data");
assert.equal((await q(LIST_ORDERS_SQL, ordersParams("nobody"))).length, 0, "list_orders: an unknown company got rows");
assert.equal((await q(LIST_ORDERS_SQL, ordersParams("demo", { cust: "%", lim: 50 }))).length, 0, "a % in a filter must not act as a wildcard");
const demoTotals = (await q(SUMMARY_TOTALS_SQL, ["demo", null, null]))[0];
assert.equal(demoTotals.revenue, total, "summary totals must match the total revenue");
assert.equal((await q(SUMMARY_TOTALS_SQL, ["nobody", null, null]))[0].orders, 0);
console.log("ok: list_orders paging, filters and summary totals");
// 7. create_order's four statements, against real rows.
const buyer = (await q("SELECT email FROM public.customers WHERE org_id = 'demo' ORDER BY customer_id LIMIT 1"))[0].email;
const goods = await q("SELECT lower(name) AS key, list_price::float8 AS price FROM public.products WHERE org_id = 'demo' ORDER BY product_id LIMIT 2");
const keys = goods.map((g) => g.key);
const countOrders = async () => (await q("SELECT count(*)::int AS n FROM public.orders"))[0].n;
const before = await countOrders();
const [cust] = await q(CREATE_ORDER_SQL.customer, ["demo", buyer.toUpperCase()]);
assert.equal((await q(CREATE_ORDER_SQL.products, ["demo", keys])).length, 2);
await q("BEGIN");
const [made] = await q(CREATE_ORDER_SQL.order, ["demo", cust.customer_id, null]);
const madeLines = await q(CREATE_ORDER_SQL.items, ["demo", made.order_id, keys, [3, 1]]);
await q("COMMIT");
assert.deepEqual(madeLines.map((l) => [l.quantity, l.unit_price]).sort(), [[3, goods[0].price], [1, goods[1].price]].sort(), "each line must copy the list price");
assert.equal(await countOrders(), before + 1);
// A line that breaks a rule (quantity 0) rolls the whole order back.
await q("BEGIN");
const [half] = await q(CREATE_ORDER_SQL.order, ["demo", cust.customer_id, null]);
await assert.rejects(q(CREATE_ORDER_SQL.items, ["demo", half.order_id, keys, [1, 0]]), /check/i);
await q("ROLLBACK");
assert.equal(await countOrders(), before + 1, "a failed line must leave no order behind");
// Another company cannot find the demo company's customer or products, or order for that customer.
assert.equal((await q(CREATE_ORDER_SQL.customer, ["rival", buyer])).length, 0);
assert.equal((await q(CREATE_ORDER_SQL.products, ["rival", keys])).length, 0);
await assert.rejects(q(CREATE_ORDER_SQL.order, ["rival", cust.customer_id, null]), /foreign key/i);
console.log("ok: create_order saves all or nothing, copies prices, and stays inside one company");

// 5. `npm run embed` loads each company's policies and product embeddings, as stockroom_app, replacing old versions.
const asQuery = async (sql, params) => db.query(sql, params);
const policyDocs = (set) =>
  readdirSync(new URL(`../policies/${set}/`, import.meta.url)).sort().map((file) => ({
    id: file.replace(/\.txt$/, ""),
    ...splitRules(readFileSync(new URL(`../policies/${set}/${file}`, import.meta.url), "utf8")),
  }));
for (const [org, set] of [["demo", "standard"], ["rival", "strict"]]) {
  const documents = policyDocs(set);
  const asApp = { switchRole: true }; // PGlite logs in as a superuser, so it steps down to the app role
  const products = await readProducts(asQuery, org, asApp);
  assert.ok(products.length > 0, `${org} should have products to embed`);
  const texts = [...documents.flatMap((d) => d.passages.map((p) => p.content)), ...products.map((p) => productText(p.name, p.category))];
  const vectors = await embedWith(texts, "test");
  let n = 0;
  for (const d of documents) for (const p of d.passages) p.vector = vectors[n++];
  const productVectors = products.map((p) => ({ id: p.id, vector: vectors[n++] }));
  const first = await loadCompany(asQuery, org, documents, productVectors, asApp);
  await loadCompany(asQuery, org, documents, productVectors, asApp); // twice: replaced, not doubled
  const [counts] = await q(
    `SELECT (SELECT count(*)::int FROM policy_passages WHERE org_id = $1) AS passages,
            (SELECT min(version)::int FROM policy_documents WHERE org_id = $1) AS version,
            (SELECT count(*)::int FROM products WHERE org_id = $1 AND description_embedding IS NOT NULL) AS embedded`, [org]);
  assert.equal(counts.passages, first.passages, `${org}: a second run must replace the passages, not add to them`);
  assert.equal(counts.version, 2, `${org}: the document version goes up on each run`);
  assert.equal(counts.embedded, products.length, `${org}: every product gets an embedding`);
}
// Each company has only its own rules: the strict set's discount limit is 10%, the standard set's 25%.
assert.equal((await q("SELECT count(*)::int AS n FROM policy_passages WHERE org_id = 'rival' AND content LIKE '%25%'"))[0].n, 0);
assert.ok((await q("SELECT count(*)::int AS n FROM policy_passages WHERE org_id = 'demo' AND content LIKE '%25%'"))[0].n > 0);
// A passage cannot point at a document that is not its own company's (the composite foreign key).
await assert.rejects(
  db.query(`INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
            SELECT 'rival', 'no-such-document', 1, 'x', embedding FROM policy_passages WHERE org_id = 'demo' LIMIT 1`),
  /foreign key/i,
);
// The script refuses to run as anyone but stockroom_app (here: the superuser, with no role switch)...
await assert.rejects(readProducts(asQuery, "demo"), /not stockroom_app/);
// ...and refuses a company that has no products (a mistyped company id), writing nothing.
await assert.rejects(readProducts(asQuery, "nosuchcompany", { switchRole: true }), /No products found/);
await assert.rejects(loadCompany(asQuery, "nosuchcompany", policyDocs("strict").map((d) => ({ ...d, passages: d.passages.map((p) => ({ ...p, vector: testEmbedText("x") })) })), [], { switchRole: true }), /No products found/);
assert.equal((await q("SELECT count(*)::int AS n FROM policy_documents WHERE org_id = 'nosuchcompany'"))[0].n, 0);
// As the Worker's role with no company set, nobody sees any passage.
await db.exec("SET ROLE stockroom_app");
assert.equal((await q("SELECT count(*)::int AS n FROM policy_passages"))[0].n, 0, "no company set must see no passages");
await db.exec("RESET ROLE");
console.log("ok: embed loads each company's own policies and products, replaces old versions, and stays inside one company");
console.log("ALL CHECKS PASSED");
