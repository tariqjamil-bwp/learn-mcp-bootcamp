# Releasing Stockroom

One code base, three environments. A change reaches customers only by walking through all three.

| | dev | staging | production |
| --- | --- | --- | --- |
| Where | your computer, `npm run dev` | Cloudflare, Worker `learn-mcp-step-18-staging` | Cloudflare, Worker `learn-mcp-step-18` |
| Address | `http://localhost:8787` | `https://learn-mcp-step-18-staging.tj-yazman.workers.dev` | `https://learn-mcp-step-18.tj-yazman.workers.dev` |
| Sign-in database (D1) | local copy | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-13-auth` (reused: the Free plan has no free D1 slot) |
| Business database | PGlite in tests | Neon branch `step-18-staging` via its own Hyperdrive | Neon branch `step-18` via its own Hyperdrive |
| Queues, Workflow, KV | local | own set, names end `-staging` | own set |
| Secrets | `.dev.vars` | `wrangler secret put ... --env staging` | `wrangler secret put ...` |
| Who deploys | you | CI on every merge to `main` | CI after you press Approve |

`test/release.test.ts` fails if staging and production ever share a Worker name, address, D1, KV, Hyperdrive, Workflow or queue. The cross-tenant check `npm run live:isolation` also proves that a staging token and a staging account do not work on production.

Custom domain: not set up (no domain on this Cloudflare account). To add one later, put `"routes": [{ "pattern": "mcp.example.com", "custom_domain": true }]` in each environment, change `BASE_URL` to match, and run `npm run register:evals:*` again, because OAuth tokens are bound to the address.

## Secrets, per environment

| Secret | Where it lives | Notes |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | `wrangler secret put` in each environment, a DIFFERENT value in each | Signs sign-in tokens, so a staging token is never valid on production. Staging: a new value (`openssl rand -base64 48`). **Production keeps the value steps 13 to 17 use**, because it reuses their sign-in database, whose signing key is sealed under that value. Copy it from **step 13's** `.dev.vars`: step 17's local file holds a different value, and using it makes the token step fail with "Failed to decrypt private key". Changing it later means deleting the one `jwks` row in D1 first (as in step 14). The weak shared value is a known limit; the fix is a production D1 of its own. |
| `CONFIRM_SECRET` | the same, a different value in each | Seals confirmations (`openssl rand -base64 48`). |
| Neon owner login | GitHub Environment secrets `STAGING_DATABASE_URL` / `PRODUCTION_DATABASE_URL`, and your local `.dev.vars.staging` / `.dev.vars.production` | Only the migration scripts use it. The Worker reaches Neon through Hyperdrive. |
| Cloudflare API token | GitHub Environment secret | Edit rights for Workers, D1, Queues, KV, Hyperdrive, Workflows. |
| `ANTHROPIC_API_KEY` | GitHub Environment `staging` only | Pays for the 30 evals (about $0.63 a run). |
| `EVAL_USER_EMAIL`, `EVAL_USER_PASSWORD` | GitHub Environment `staging` only | A normal account on STAGING that the evals sign in with. It has no access to production. |

Nothing above is in the repository. `wrangler.jsonc` holds ids, which are not secret.

## First-time setup

The numbered list of commands (resources, secrets, GitHub settings) was given in the Claude thread for step 18. In short: free one D1 slot and two Hyperdrive slots, create the new resources, paste each id into `wrangler.jsonc` (replacing every `TODO-...`), put the secrets, deploy staging then production once by hand, register the eval clients, create the eval user, add the GitHub secrets, copy `ci/step-18.yml` to `.github/workflows/`.

## Release checklist

Before you merge to `main`:

- [ ] `npm run typecheck` and `npm test` pass on your computer (CI repeats them).
- [ ] If a tool name, description or input changed: `npm run evals` locally, and the table in `evals/results/` looks right.
- [ ] `package.json` `version` raised (see below) and `CHANGELOG.md` has a line for it.
- [ ] Database changes are NEW numbered files in `db/migrations/` or `migrations/`, never edits to old ones, and they work with the OLD code too (see "Order of a release").
- [ ] No secret in the diff: `git diff --stat` shows no `.dev.vars*`.

What CI does, in order, and where it can stop the release:

1. `test`: type check, cross-tenant tests, all tests. Red means nothing deploys.
2. `deploy-staging`: migrations, deploy, `/healthz` must say `staging`.
3. `staging-checks`: `live:isolation` (two real accounts) and the 30 evals with the gate in `evals/gate.json`. A pass rate under 90% blocks the release.
4. `deploy-production`: waits for you to press **Approve** (GitHub Environment "production"), then migrates, deploys, and checks `/healthz` says `production` and `/mcp` still answers 401 without a token.

Before you press Approve, open the staging address in Claude and ChatGPT and run the [cross-client test plan](TEST-PLAN.md). The evals prove the right tool is chosen; only the apps show whether the screens draw.

### Versioning

`MAJOR.MINOR.PATCH` in `package.json` and `CHANGELOG.md`.

| Raise | When | Example |
| --- | --- | --- |
| PATCH | a fix that changes no tool | a wrong total, a typo in a description |
| MINOR | a new tool or a new optional input | `list_recent_events` |
| MAJOR | a tool is removed or renamed, or an input becomes required | clients that already work would break |

Cloudflare also gives every deploy a **version id**. `/healthz` shows it, and every log line carries it in Workers Logs, so a log line can be tied to the exact release.

## Gradual rollout (for a risky change)

`npm run deploy:production` sends 100% of traffic to the new code at once. For a change you are nervous about, use versions instead. Your first-ever deploy of a Worker must be `npm run deploy:production`; this path is for every release after it.

```bash
npm run versions:upload:production
```
Uploads the code as a new version and serves nobody. It prints the new version id.

```bash
npx wrangler deployments list
```
Shows the id of the version that is live now (the old one).

```bash
npx wrangler versions deploy NEW_ID@10% OLD_ID@90% --yes
```
Sends 10% of requests to the new version. Watch the logs for 10 to 15 minutes (see below). Then `NEW_ID@50% OLD_ID@50%`, then `NEW_ID@100%`.

Two limits to remember. A Durable Object only ever runs one version at a time, and an object is reset when it moves to a new version, so a gradual rollout resets each person's draft order once. And `wrangler versions upload` is refused when the change adds or changes a Durable Object class (a `migrations` entry): that kind of release must use `npm run deploy:production`, on its own, and cannot be rolled back past that point.

## Rollback

```bash
npx wrangler deployments list
```
Lists the recent versions with their ids and dates.

```bash
npx wrangler rollback OLD_VERSION_ID --message "why"
```
Makes that version live again for 100% of traffic. Takes seconds. Add `--env staging` to roll back staging.

What a rollback does NOT undo: database changes (Neon or D1), secrets, queues, and anything already in them. That is why migrations must work with both the old and the new code: add a column first, deploy code that uses it, and only much later remove the old one. It is blocked if a Durable Object migration happened between the two versions, or if the old version used a resource that no longer exists. Cloudflare keeps the 100 most recent versions.

### Practice rollback (do it once on staging, write what you saw in NOTES.md)

1. `npx wrangler deployments list --env staging`, note the live version id `A`.
2. Make a harmless change (add a space to a tool description), `npm run deploy:staging`. Open `/healthz`: the version id is now `B`.
3. `npx wrangler rollback A --env staging --message "practice"`. Open `/healthz` again: it says `A`.
4. Check `/mcp` still answers 401 without a token, and note how long step 3 took.

## After each release: what to watch (first 30 minutes)

In the Cloudflare dashboard, Worker, **Observability**. See [OBSERVABILITY.md](OBSERVABILITY.md) for the fields.

| Look at | Normal | Roll back if |
| --- | --- | --- |
| Logs, `event = tool_call`, group by `error_type` | a few `refused` and `not_allowed` | `exception` or `database` appear that were not there before, or `invalid_request` jumps |
| Logs, same, filter on the NEW version id | the same mix as the old version | only the new version shows errors |
| `event = queue_message`, `result` | `ok` | many `retry` or dead-letter lines |
| Traces, a `list_orders` call | about 2 s, mostly waiting for the database | a new long bar |
| `GET /healthz` | `{"ok":true,"environment":"production",...}` | anything else |
| One real call from Claude and one from ChatGPT | answers, screens draw | either fails |
