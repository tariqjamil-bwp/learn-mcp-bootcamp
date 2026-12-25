// Applies the numbered SQL files in db/migrations/ in order, once each, to EVERY tenant database:
// the shared one, then each dedicated one.
// Run with: npm run migrate   (reads .dev.vars)   or   npm run migrate:live   (reads .dev.vars.live)
//   MIGRATE_DATABASE_URL          the shared database (owner login). Falls back to DATABASE_URL.
//   MIGRATE_TENANT_DATABASE_URLS  dedicated databases, separated by commas (owner logins). Optional.
// Which files already ran is recorded in the table public.schema_migrations of EACH database,
// so running it again does nothing new. Each file runs in one transaction: if a statement
// fails, that file is rolled back and nothing is recorded for it.
// One database failing does not stop the others, but the run ends with an error and a summary,
// so you can see which databases are behind and fix them. (A half-migrated fleet is the real
// danger of a database per company.)
import { readdir, readFile } from "node:fs/promises";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

// Node needs the "ws" package to open the WebSocket that the Neon driver uses.
neonConfig.webSocketConstructor = ws;

const shared = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!shared) {
  console.error("DATABASE_URL is missing. Add it to .dev.vars first.");
  process.exit(1);
}
const dedicated = (process.env.MIGRATE_TENANT_DATABASE_URLS ?? "").split(",").map((u) => u.trim()).filter(Boolean);
const targets = [{ label: "shared", url: shared }, ...dedicated.map((url, i) => ({ label: `dedicated #${i + 1}`, url }))];

const files = (await readdir(new URL("../db/migrations/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort();

// Returns "ok" or "failed". Never throws, so the next database still gets its turn.
async function migrate({ label, url }) {
  // Show which database we are about to change, without the password.
  const { host, pathname } = new URL(url);
  console.log(`\n[${label}] Database: ${host}${pathname}`);
  const pool = new Pool({ connectionString: url });
  // Print connection errors in plain words instead of a huge object.
  pool.on("error", (err) => console.error("Pool error:", err.message));
  let client;
  try {
    client = await pool.connect();
  } catch (err) {
    console.error(`[${label}] Could not connect:`, err?.message ?? err);
    await pool.end().catch(() => {});
    return "failed";
  }
  let result = "ok";
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        filename   text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const done = new Set((await client.query("SELECT filename FROM public.schema_migrations")).rows.map((r) => r.filename));
    let ran = 0;
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`[${label}] applied ${file}`);
        ran++;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        console.error(`[${label}] FAILED ${file}: ${err.message}`);
        result = "failed";
        break;
      }
    }
    if (ran === 0 && result === "ok") console.log(`[${label}] Nothing new to apply.`);
  } finally {
    client.release();
    await pool.end();
  }
  return result;
}

const summary = [];
for (const target of targets) summary.push([target.label, await migrate(target)]);

console.log("\nSummary:");
for (const [label, result] of summary) console.log(`  ${label}: ${result}`);
if (summary.some(([, r]) => r === "failed")) {
  console.error("At least one database failed. Fix it and run the same command again: finished databases will do nothing.");
  process.exitCode = 1;
}
