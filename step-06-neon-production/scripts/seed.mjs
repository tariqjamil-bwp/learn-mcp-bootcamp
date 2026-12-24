// Copies the demo company's sales data into YOUR company, so your signed-in account sees it.
// Run with: npm run seed -- <your-company-id>
// (the company id is shown at /api/auth/organization/list after you sign in, or in the
// `organization` table of the D1 database). It is safe to run twice.
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { SEED_STATEMENTS, checkOrgId } from "./seed-sql.mjs";

neonConfig.webSocketConstructor = ws;

const orgId = process.argv[2];
try {
  checkOrgId(orgId);
} catch (err) {
  console.error(err.message);
  console.error("Usage: npm run seed -- <your-company-id>");
  process.exit(1);
}

const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;

if (!url) {
  console.error("DATABASE_URL is missing. Add it to .dev.vars first.");
  process.exit(1);
}

const { host, pathname } = new URL(url);
console.log(`Database: ${host}${pathname}`);
console.log(`Copying the demo company into: ${orgId}`);

const pool = new Pool({ connectionString: url });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  for (const sql of SEED_STATEMENTS) await client.query(sql, [orgId]);
  await client.query("COMMIT");
  const { rows } = await client.query(
    `SELECT 'customers' AS "table", count(*)::int AS rows FROM public.customers WHERE org_id = $1
     UNION ALL SELECT 'products', count(*)::int FROM public.products WHERE org_id = $1
     UNION ALL SELECT 'orders', count(*)::int FROM public.orders WHERE org_id = $1
     UNION ALL SELECT 'order_items', count(*)::int FROM public.order_items WHERE org_id = $1`,
    [orgId],
  );
  console.table(rows);
} catch (err) {
  await client.query("ROLLBACK");
  console.error("Seed failed, nothing was saved:", err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
