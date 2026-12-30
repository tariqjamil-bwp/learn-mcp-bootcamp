// The one place that talks to Neon Postgres.
//
// Every query in this project is FIXED SQL that we wrote (see questions.ts and sales.ts).
// Values (the company id, dates, a limit) travel separately as parameters ($1, $2 ...),
// so the database treats them as data and never as SQL. Nothing the model sends is ever
// joined into the SQL text.
import { Client } from "pg";
import { env } from "cloudflare:workers";
import type { TenantContext } from "./tenant";

export type Row = Record<string, unknown>;

// Runs one SQL statement on the connection that forTenant opened.
export type Query = (text: string, params?: unknown[]) => Promise<Row[]>;

// The tenant router: turns a tenant context into the right database connection.
// - shared tier:    the shared Hyperdrive config (Neon database "neondb").
// - dedicated tier: the company's OWN Hyperdrive config, named in the tenant table (D1).
// Tools never see this: they call forTenant(ctx, ...) and cannot tell which tier answered.
// It fails closed: a dedicated company is never quietly served from the shared database.
export type Routing = Pick<TenantContext, "orgId" | "tier" | "dbBinding">;

// Only bindings named like this can be chosen, so a bad row in the tenant table can never
// point a company at, say, the shared config or some other binding.
const DEDICATED_BINDING = /^HYPERDRIVE_[A-Z0-9_]+$/;

// `bindings` is the Worker env; tests pass a fake one.
export function connectionFor(ctx: Routing, bindings: object = env): string {
  if (ctx.tier === "shared") return (bindings as Env).HYPERDRIVE.connectionString;
  if (ctx.tier !== "dedicated" || !ctx.dbBinding || !DEDICATED_BINDING.test(ctx.dbBinding)) {
    throw new Error("This company's database is not set up correctly.");
  }
  // Dynamic lookup on purpose: each dedicated company brings its own binding name.
  const binding = (bindings as Record<string, { connectionString?: string } | undefined>)[ctx.dbBinding];
  if (!binding?.connectionString) throw new Error("This company's database is not set up correctly.");
  return binding.connectionString;
}

// The ONLY way to reach Neon from this project. It runs `fn` in one transaction, on one
// connection, for one company:
//   BEGIN -> tell Postgres which company is calling -> the tool's queries -> COMMIT
// If anything throws, everything is rolled back.
//
// - `ctx` comes from the verified token and D1 (tenant.ts), never from tool input.
// - The row-level security policies (db/migrations/0007) compare every row's org_id with
//   app.tenant_id. If it is not set, they match nothing, so no rows come back. A dedicated
//   database has the same policies, so the guard is the same on both tiers.
// - The `true` in set_config means "for this transaction only". Hyperdrive reuses
//   connections, so without it the next request could inherit this company.
// - Hyperdrive's query cache is OFF for these databases: it can't see app.tenant_id, so it
//   could answer one company with another company's rows.
export async function forTenant<T>(ctx: Routing, fn: (q: Query) => Promise<T>): Promise<T> {
  if (!ctx.orgId) throw new Error("forTenant needs a company.");
  const connectionString = connectionFor(ctx);
  // A Worker can't keep a connection between requests. Opening one here is cheap, because
  // Hyperdrive already holds warm connections to Neon.
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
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
