// The one place that talks to Neon Postgres.
//
// Every query in this project is FIXED SQL that we wrote (see questions.ts and sales.ts).
// Values (the company id, dates, a limit) travel separately as parameters ($1, $2 ...),
// so the database treats them as data and never as SQL. Nothing the model sends is ever
// joined into the SQL text.
import { neon } from "@neondatabase/serverless";
import { env } from "cloudflare:workers";

export type Row = Record<string, unknown>;

// Runs one SQL statement over HTTPS (the Worker cannot keep a long-lived TCP connection
// between requests, so each query is one fetch to Neon).
export async function query(text: string, params: unknown[] = []): Promise<Row[]> {
  const sql = neon(env.DATABASE_URL);
  return (await sql.query(text, params)) as Row[];
}
