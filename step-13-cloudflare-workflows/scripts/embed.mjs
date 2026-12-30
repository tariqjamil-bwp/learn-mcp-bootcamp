// Loads one company's sales policies and product embeddings, so search by meaning has something to find.
// Run with: npm run embed -- <company-id> <standard|strict>              (the shared database)
//       or: npm run embed -- <company-id> <standard|strict> dedicated    (the first dedicated database)
//       or: npm run embed:live -- ...                                    (the graded database, .dev.vars.live)
//
// <standard|strict> picks a folder in policies/: "strict" has the lower discount limit.
// It is safe to run twice: each document is replaced, not added to.
//
// Which database: DATABASE_URL for the shared one; for "dedicated" the same login on the host and
// database of the FIRST url in MIGRATE_TENANT_DATABASE_URLS (the enterprise company).
// It logs in as stockroom_app, the Worker's role, so row-level security applies exactly as it does
// for the Worker. It checks that role first and refuses to run as the owner.
//
// Which embedder: the real model (Workers AI, through wrangler's getPlatformProxy, so it uses your
// `wrangler login` and needs no API token) unless EMBEDDER=test. Test vectors are refused for :live,
// because they would sit in the real data and quietly make every search wrong.
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { readFileSync, readdirSync } from "node:fs";
import { checkOrgId } from "./seed-sql.mjs";
import { loadCompany, readProducts } from "./embed-load.mjs";
import { chooseEmbedder, embedWith } from "../src/embed-core.ts";
import { productText, splitRules } from "../src/policy-text.ts";

neonConfig.webSocketConstructor = ws;

const args = process.argv.slice(2);
const live = args[0] === "--live";
const [orgId, policySet, target] = live ? args.slice(1) : args;

function fail(message) {
  console.error(message);
  process.exit(1);
}

try {
  checkOrgId(orgId);
} catch (err) {
  fail(`${err.message}\nUsage: npm run embed -- <company-id> <standard|strict> [dedicated]`);
}
if (!["standard", "strict"].includes(policySet ?? "")) fail('The second argument must be "standard" or "strict".');
if (target !== undefined && target !== "dedicated") fail('The third argument can only be "dedicated".');

let embedder;
try {
  embedder = chooseEmbedder(process.env.EMBEDDER);
} catch (err) {
  fail(err.message);
}
if (live && embedder === "test") fail("Refusing: EMBEDDER=test must not be used with embed:live. Test vectors in the real data would ruin search.");

// ALWAYS the app role's login (DATABASE_URL), never the owner's. For the dedicated company, the
// host and database name come from the first URL in MIGRATE_TENANT_DATABASE_URLS, but the
// login (user and password) stays the app role's. There is no fallback to an owner URL.
function connectionUrl() {
  const app = process.env.DATABASE_URL;
  if (!app) fail("DATABASE_URL (the app role's login) is missing from the env file.");
  if (target !== "dedicated") return app;
  const tenant = (process.env.MIGRATE_TENANT_DATABASE_URLS ?? "").split(",")[0]?.trim();
  if (!tenant) fail("MIGRATE_TENANT_DATABASE_URLS has no database for the dedicated company.");
  const url = new URL(app);
  const from = new URL(tenant);
  url.host = from.host;
  url.pathname = from.pathname;
  return url.toString();
}
const url = connectionUrl();

// Read and split the policy files first: a bad file should fail before anything is embedded.
const dir = new URL(`../policies/${policySet}/`, import.meta.url);
const documents = readdirSync(dir)
  .filter((f) => f.endsWith(".txt"))
  .sort()
  .map((file) => ({ id: file.replace(/\.txt$/, ""), ...splitRules(readFileSync(new URL(file, dir), "utf8")) }));
if (documents.length === 0) fail(`No .txt files in policies/${policySet}/.`);

const { host, pathname } = new URL(url);
console.log(`Database: ${host}${pathname}`);
console.log(`Company: ${orgId}   policies: ${policySet}   embedder: ${embedder}${live ? "   (LIVE)" : ""}`);

const pool = new Pool({ connectionString: url });
const client = await pool.connect();
const query = (sql, params) => client.query(sql, params);
let proxy;
try {
  const products = await readProducts(query, orgId);

  let ai;
  if (embedder === "real") {
    // The AI binding only exists inside Cloudflare, so wrangler gives us a connection to it.
    const { getPlatformProxy } = await import("wrangler");
    proxy = await getPlatformProxy({ configPath: "wrangler.jsonc" });
    ai = proxy.env.AI;
  }

  // Embed everything BEFORE opening the writing transaction, so it never waits on the network.
  const passageTexts = documents.flatMap((d) => d.passages.map((p) => p.content));
  const productTexts = products.map((p) => productText(p.name, p.category));
  const vectors = await embedWith([...passageTexts, ...productTexts], embedder, ai);
  let next = 0;
  for (const doc of documents) for (const p of doc.passages) p.vector = vectors[next++];
  const productVectors = products.map((p) => ({ id: p.id, vector: vectors[next++] }));

  const result = await loadCompany(query, orgId, documents, productVectors);
  console.table([result]);
} catch (err) {
  console.error("Embed failed, nothing was saved:", err.message);
  process.exitCode = 1;
} finally {
  await proxy?.dispose();
  client.release();
  await pool.end();
}
