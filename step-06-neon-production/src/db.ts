// The one place that talks to Neon Postgres.
//
// Every query in this project is FIXED SQL that we wrote (see questions.ts and sales.ts).
// Values (the company id, dates, a limit) travel separately as parameters ($1, $2 ...),
// so the database treats them as data and never as SQL. Nothing the model sends is ever
// joined into the SQL text.
import { Client } from "pg";
import { env } from "cloudflare:workers";

export type Row = Record<string, unknown>;

// Runs one SQL statement on the connection that forTenant opened.
export type Query = (text: string, params?: unknown[]) => Promise<Row[]>;

// The ONLY way to reach Neon from this project. It runs `fn` in one transaction, on one
// connection, for one company:
//   BEGIN -> tell Postgres which company is calling -> the tool's queries -> COMMIT
// If anything throws, everything is rolled back.
//
// - `orgId` comes from the verified token (identity.ts), never from tool input.
// - The row-level security policies (db/migrations/0007) compare every row's org_id with
//   app.tenant_id. If it is not set, they match nothing, so no rows come back.
// - The `true` in set_config means "for this transaction only". Hyperdrive reuses
//   connections, so without it the next request could inherit this company.
// - Hyperdrive's query cache is OFF for this database: it can't see app.tenant_id, so it
//   could answer one company with another company's rows.
export async function forTenant<T>(orgId: string, fn: (q: Query) => Promise<T>): Promise<T> {
  if (!orgId) throw new Error("forTenant needs a company.");
  // A Worker can't keep a connection between requests. Opening one here is cheap, because
  // Hyperdrive already holds warm connections to Neon.
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(async (text, params = []) => (await client.query(text, params)).rows as Row[]);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    // If the connection is already broken, ROLLBACK fails too; the original error matters more.
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}
