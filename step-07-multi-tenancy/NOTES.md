# Step 07 notes: multi-tenancy

Live MCP URL: https://learn-mcp-step-07.tj-yazman.workers.dev/mcp

Design write-up and the three-model comparison: see `TENANCY.md`.

## What was built
- **Pool + silo.** Most companies share one Neon database (shared tables, forced row-level security). A company on the `dedicated` tier gets its own Neon database (`stockroom_enterprise`) behind its own Hyperdrive binding.
- **Tenant context.** `{orgId, userId, role, tier, dbBinding}` is built once per request. The company comes from the verified token. Role and tier are re-read from D1 on every request; any problem returns 403 (fail closed).
- **Router.** `forTenant(ctx, fn)` picks the connection. Dedicated tier uses `env[ctx.dbBinding]` (name must match `HYPERDRIVE_[A-Z0-9_]+`) and never falls back to the shared database. It runs `set_config('app.tenant_id', orgId, true)` inside a transaction.
- **Tenant-scoped names.** `tenantKey()` gives `org:<id>:...` for KV and similar stores.
- **Company chooser** at sign-in for people who belong to several companies.
- **New tools:** `get_company_settings`, `update_company_settings` (admin), `list_my_companies`, `invite_member` (admin), `remove_member` (admin; no self-removal, no removal of the last admin). No tool takes a company or user id.

## Tests
- 244 tests pass in the build container (typecheck clean). Includes two PGlite databases (shared and dedicated) proving data never crosses between them or between companies.
- Run `npm test` and `npm run typecheck` yourself before tagging.

## Live checks
- `claude.png`: Claude connected to step 07 lists the 5 most recent orders, the company settings and the company list for the signed-in company.
- `claude-refusal.png`: asked for another company's orders by id; the tools have no company parameter, so Claude cannot ask for it.
- `chatgpt.png`: ChatGPT connected to step 07, settings shown, order flow tested.
- Neon check: an order created through ChatGPT (signed in as the shared-tier test company) raised that company from 125 to 126 orders in the shared database; the dedicated database stayed at 125.

## Not done / honest gaps
- The live dedicated-tier test (sign in as the dedicated company in ChatGPT and see its order land in `stockroom_enterprise`) was **not completed**. It is covered by the PGlite tests and the seed check, not by a live order.
- Optional SSO (prompt 6) was skipped on purpose.
- The Worker returned Cloudflare error 1102 (resource limits) once at sign-in; the likely cause is password hashing CPU on the Free plan. Not root-caused.
- After the last deploy, `src/mcp.ts` instructions text was corrected (write tools listed); redeploy with `npm run deploy` to publish it.

## Lessons
- Answer NO when Wrangler asks to add a binding to the config; it duplicated and overwrote bindings.
- Re-sent files were sometimes stale on disk; verify with a diff after copying.
- Crop emails and the address bar out of screenshots; the fork is public.
