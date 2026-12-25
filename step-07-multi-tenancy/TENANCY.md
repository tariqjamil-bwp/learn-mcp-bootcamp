# Tenancy decision record (step 07)

Status: written with Claude, to be reread and defended by Tariq.

## The question

Stockroom sells to many small distributors and one large retailer that insists on its own database and sign-in. One deployment serves them all. How do we keep each company's data apart?

## The three isolation models

| | Shared tables + RLS (pool) | Schema per company (bridge) | Database per company (silo) |
|---|---|---|---|
| Isolation | Good, but only as strong as the policies and the code that sets the company | Better: a wrong query hits an empty schema | Strongest: a wrong query cannot see another company at all |
| Cost | Lowest: one database, one set of tables | Medium: one database, many schemas | Highest: a compute and a connection config per company |
| Migrations | Run once | Run once per schema (hundreds of runs, a slow rollout, partial failures) | Run once per database, same problem |
| Noisy neighbour | A heavy company slows everyone sharing the database | Same: one compute is shared | None: the company has its own compute |
| Backups / restore | Restoring one company means a surgical copy of its rows | Restore a schema, awkward | Restore one database, clean |
| Compliance | Hard to promise "your data is separate" | Better | Easiest: own location, own keys, own deletion |
| Neon fit | Default | Poor fit: many schemas strain tooling | Good: branches and projects are cheap |

## Decision

- **Most companies (tier `shared`)**: shared tables with forced row-level security, set for one transaction through `forTenant` (step 06). Cheapest, one migration run, easy to add a company.
- **Enterprise (tier `dedicated`)**: its own Neon database, reached through its own Hyperdrive config. Chosen because it pays for the isolation and may have to prove separation to its auditors.
- **Schema per company: not used.** It costs the migration pain of a database per company and gives less isolation than one.
- The tool code must not know which tier it is on. One router returns the right connection.
- Tier is read from our own `tenant` table in D1, never from the token or from tool input. D1 and not Neon, because the router must know the tier before it can choose a Neon database.
- A dedicated company here is a separate Neon *database* (`stockroom_enterprise`) on the same branch and compute. That separates the data, not the compute. A noisy neighbour is fully solved only by a separate Neon project, which a paying enterprise could be moved to later with one new Hyperdrive config and one `tenant` row change.

Cost of this choice: two code paths to test, and migrations must run against every dedicated database as well as the shared one.

## Every place the server touches company data

| Place | What it does now | How it gets the company (target) |
|---|---|---|
| `src/index.ts` `/mcp` | verifies token, calls `resolveIdentity` | the one place the tenant context is built, once per request |
| `src/identity.ts` | company from the token claim, role from D1 `member` each request, 403 if not a member | grows into the tenant module (adds tier) |
| `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order` | read `orgId` from `currentIdentity()` then `forTenant(orgId, ...)` | receive the tenant context, not a bare id |
| `list_company_members` | D1 query filtered by `organizationId` from the identity | same context; stays admin-checked |
| `src/db.ts` `forTenant` | transaction + `set_config('app.tenant_id', ..., true)`; RLS on all five tables | becomes the shared-tier path of the tenant router |
| Neon RLS (migration 0007) | forced RLS, role `stockroom_app` has no BYPASSRLS | unchanged; same migration applied to the dedicated database |
| Hyperdrive | shared config, query cache OFF | a second config for the dedicated database; cache stays OFF |
| Workers KV | not used since step 05 | per-company settings under `org:<orgId>:settings` via `tenantKey()` |
| Resources and prompts | none registered | if added, they take the tenant context like tools |
| Logs | `console.error("database error", {name, code, table, constraint})` | add `orgId` and `requestId` to every log line, never row data |
| D1 auth tables | users, sessions, organisations, members | read only by the tenant module and the company tools |
| Sign-in pages, OAuth tokens | token carries the company claim | one company per token; switching means reconnecting |

## Open risks to test in prompt 7

1. A tool called with a made-up company or user id argument must be rejected (no tool takes one).
2. A removed member or demoted admin must lose access on the next call.
3. A query with its WHERE removed must still return nothing for another company (RLS).
4. A dedicated company must never be routed to the shared database, and the reverse.
5. KV keys must always start with `org:<orgId>:`.

## Test results

Run with `npm test` (244 tests, all passing when written). The cross-tenant suite is in `tests/tenancy/`:
two companies, **acme** (shared tier, database "shared") and **big** (dedicated tier, its own database,
reached through its own binding). Every attempt below must fail, and does.

| Attempt | Result |
|---|---|
| Acme's tools read Big's rows, and the reverse, through every tool | Nothing of the other company comes back (data.test.ts) |
| A query with its WHERE clause removed, on every business table, on both tiers | Only the caller's own rows (row-level security) |
| The router sends a company to the other company's database (simulated bug) | Zero rows: RLS holds on both tiers |
| A dedicated company with no binding, a missing binding, or the shared binding's name | Refused before any connection opens; never falls back to shared |
| Insert, update or delete another company's rows, on both tiers | Insert refused by RLS; update and delete touch 0 rows |
| Guessed paging cursors and order ids | Nothing of the other company |
| `create_order` naming the other company's customer or product | Same answer as for a stranger; nothing created |
| `org_id` / `orgId` in tool arguments | Ignored; no tool accepts a company or user id (access.test.ts) |
| Settings and their KV cache entries | Separate rows and keys (`org:acme:settings`, `org:big:settings`) |
| Switching to a company the person doesn't belong to | 403 both ways |
| A token with no company, or a made-up one | 403 |
| A role claim inside the token | Ignored; the role comes from the member table |
| A removed member's next request | 403; their other company still works |
| A demoted admin on an admin tool | Forbidden on the next call |
| A bad `tenant` row (dedicated with no binding, unknown tier) | The database refuses to store it; the code refuses to use it |

Not tested here (needs the live deployment, prompt 8): the real second account in Claude and ChatGPT.
