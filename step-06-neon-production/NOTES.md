**Live MCP URL:** https://learn-mcp-step-06.tj-yazman.workers.dev/mcp

# Step 06 notes: production Postgres with Neon and Hyperdrive

## What I built
- The Worker now reaches Neon through **Hyperdrive**, with the `pg` driver, instead of one HTTPS call per query.
- Three new tools: `list_orders` and `get_sales_summary` (read-only) and `create_order` (the first tool that writes business data). The step 05 tools and `list_company_members` stay.
- **Row-level security (RLS)** is forced on all five business tables, so Postgres itself keeps companies apart.
- A **data matrix test** acts as one company and tries every table and every tool against another company's data.

## Hyperdrive
- **What pooling changes:** a Worker can't keep a database connection between requests, and opening a new one each time is slow. Hyperdrive keeps connections to Neon open and lends one to each request, so more users can be served at once.
- **Why the cache is off:** Hyperdrive's cache can't see which company is set for the query. The same SQL from two companies could look identical, and one company could get the other's saved rows.
- Hyperdrive uses Neon's direct connection string, not Neon's pooled one, because Hyperdrive is already the pool.
- **How I confirmed it:** after the test prompts, Cloudflare's Hyperdrive page showed the `learn-mcp-step-06` configuration active. In Neon, the Worker's connection was logged in as `stockroom_app`. The Worker's code has no other route to Neon.

## Branches and roles
| Neon branch | Used by |
| --- | --- |
| `step-06` | the deployed Worker, through Hyperdrive |
| `step-06-dev` | my local work |

| Role | What it is for |
| --- | --- |
| `neondb_owner` | runs migrations and the seed script, from my machine only |
| `stockroom_app` | the Worker: reads and writes business rows, can't change the schema, has no BYPASSRLS |

The owner role on Neon has BYPASSRLS, which means RLS doesn't apply to it. If the Worker used it, the policies would protect nothing.

## The new tools
| Tool | What it does |
| --- | --- |
| `list_orders` | Orders, newest first, 20 per page by default and 50 at most. Filters: dates, customer, product. Returns a `nextCursor` when there are more |
| `get_sales_summary` | Total revenue, orders and units, grouped by month, product or customer |
| `create_order` | Saves an order and its lines for an existing customer |

- **Cursor instead of page numbers:** the cursor remembers the last order shown (its date and id). If a new order arrives while someone is paging, nothing is repeated or skipped. It holds no company, so a forged cursor only changes where the page starts.
- **One transaction in `create_order`:** the order and its lines are saved together or not at all. An unknown customer or product gives a clear message, and nothing is saved.
- **Prices come from the catalogue**, copied into `unit_price`. The model can't send a price.
- Any member of the company may create an order.

## Tenant isolation (the main risk)
- **The company comes from the verified token**, never from tool input. No tool takes a company id.
- **Two guards:** each query filters on `org_id`, and RLS checks every row again. If a query forgets its `WHERE`, Postgres still returns only the caller's rows.
- **`forTenant` in `src/db.ts` is the only way to reach Neon.** It opens a transaction, sets `app.tenant_id` with the company as a parameter, runs the queries and commits. The setting lasts for that transaction only, so the next request on the same connection can't inherit it.
- **No company set means no rows.**
- **Same "not found"** for data that doesn't exist and data that belongs to another company.
- **TRUNCATE is revoked** for both roles, because RLS doesn't apply to it.
- **Logs** keep only the error's name, code, table and constraint, because a Postgres message can quote customer data.

## Proof: the matrix and the planted bugs
`npm test` passes 181 tests, and 111 of them are the matrix (`test/matrix.test.ts`), which runs on a real Postgres in memory (PGlite). Each bug below was planted in a separate copy of the code, caught, and removed:

| Planted bug | Failed tests |
| --- | --- |
| `list_orders` with no `WHERE` on the company | 6 |
| A policy with no `WITH CHECK` | 1 |
| A policy with `WITH CHECK (true)` | 3 |
| A query outside `forTenant` | 2 |

**What I learned:** leaving `WITH CHECK` out is not a leak by itself, because Postgres then uses the `USING` rule for writes too. The test still fails it, because the rule should be written down. `WITH CHECK (true)` is the dangerous one: it lets a company write rows into another company.

## How to run it
- `npm install`, then `npm test`, `npm run typecheck` and `npm run check:db`. None of them needs Neon.
- `npm run migrate` uses `.dev.vars` (dev branch). `npm run migrate:live` and `npm run seed:live -- <company id>` use `.dev.vars.live`. Both files are git-ignored.
- `npm run dev` also needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` (git-ignored), set to the dev branch's `stockroom_app` string.
- Prompts to try:
  1. "Show my 5 latest orders, then show the next 5."
  2. "Give me my sales summary by customer, with the total."
  3. "Create an order for ali@alitraders.example: 2 Basmati Rice 5kg and 3 Sugar 1kg."
  4. "Create an order for nobody@nowhere.example: 1 Sugar 1kg." (a clear error, nothing saved)

## Client behaviour
- **Claude:** paged through the orders with the cursor (`claude.png`), created order `MCP-EE0D41BE` for 4,410, and refused an unknown customer with nothing saved (`claude-order.png`).
- **ChatGPT:** gave the summary by customer (`chatgpt.png`): 1,267,520 from 126 orders. That is the seeded 1,263,110 from 125 orders plus one test order of 4,410, and it matches the database. It also paged through the orders (`chatgpt-paging.png`), and created order `MCP-93FABFFB` for 4,410 after asking for permission (`chatgpt-order.png`).

## Known limits
- Tested live with one company. Two companies are tested in the matrix, not with a second live account.
- Asking for the same order twice creates two orders.
- The default order date is in UTC, so just after midnight in Pakistan a new order gets yesterday's date. Giving a date avoids this, but the server refuses a date that is still "tomorrow" in UTC.
- Carried over from step 04: sign-up is open and emails are not verified.
