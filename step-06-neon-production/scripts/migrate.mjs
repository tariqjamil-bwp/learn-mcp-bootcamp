// Applies the numbered SQL files in db/migrations/ in order, once each.
// Run with: npm run migrate   (reads DATABASE_URL from .dev.vars)
// Which files already ran is recorded in the table public.schema_migrations,
// so running it again does nothing new. Each file runs in one transaction:
// if a statement fails, the whole file is rolled back and nothing is recorded.
import { readdir, readFile } from "node:fs/promises";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

// Node needs the "ws" package to open the WebSocket that the Neon driver uses.
neonConfig.webSocketConstructor = ws;

//const url = process.env.DATABASE_URL;
const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;

if (!url) {
  console.error("DATABASE_URL is missing. Add it to .dev.vars first.");
  process.exit(1);
}

// Show which database we are about to change, without the password.
const { host, pathname } = new URL(url);
console.log(`Database: ${host}${pathname}`);

const pool = new Pool({ connectionString: url });
// Print connection errors in plain words instead of a huge object.
pool.on("error", (err) => console.error("Pool error:", err.message));
let client;
try {
  client = await pool.connect();
} catch (err) {
  console.error("Could not connect to Neon:", err?.message ?? err);
  process.exit(1);
}
try {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename   text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  const done = new Set(
    (await client.query("SELECT filename FROM public.schema_migrations")).rows.map((r) => r.filename),
  );
  const files = (await readdir(new URL("../db/migrations/", import.meta.url)))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  let ran = 0;
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(new URL(`../db/migrations/${file}`, import.meta.url), "utf8");
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO public.schema_migrations (filename) VALUES ($1)", [file]);
      await client.query("COMMIT");
      console.log(`applied ${file}`);
      ran++;
    } catch (err) {
      await client.query("ROLLBACK");
      console.error(`FAILED ${file}: ${err.message}`);
      process.exitCode = 1;
      break;
    }
  }
  if (ran === 0 && !process.exitCode) console.log("Nothing new to apply.");
} finally {
  client?.release();
  await pool.end();
}
