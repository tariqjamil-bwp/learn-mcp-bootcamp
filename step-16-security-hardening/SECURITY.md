# SECURITY.md: threat model for the Stockroom MCP server (step 16)

Live server: see the first line of `NOTES.md`. Run every proof with `npm test` (575 tests) and `python3 -m pytest -q` in `python/`.

## 1. What we protect (assets)

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| Each company's sales data (customers, orders, products, policies) | Neon Postgres, forced row-level security | One company must never see another's |
| Who belongs to which company, and their role | D1 (`member`, `organization`) | Decides every permission |
| Sign-in tokens and keys | Better Auth, D1 `jwks`, Worker secret `BETTER_AUTH_SECRET` | A stolen token is a stolen person |
| The confirmation key | Worker secret `CONFIRM_SECRET` | Forging it would let an attacker confirm for a person |
| Database password | Hyperdrive config | Direct access to everything |
| Each person's draft order, webhook URL and secret | Durable Object `UserState` | Private to that person |

## 2. Who might attack (attackers)

1. **A signed-in member of company A** trying to reach company B's data or an admin's powers.
2. **A stranger** with no token, a forged token, or a real token made for a different server.
3. **Text inside the data** (a customer name, an order note, a CSV row, a policy, an event field) that tries to instruct the model: prompt injection.
4. **A malicious subscriber** who gives a webhook URL that points at someone else's network.
5. **Someone who copies the code** (it is public): they know every rule, so no rule may depend on secrecy of the code.
6. **A removed or demoted person whose background job is still running.**

## 3. Entry points

`/mcp` (28 tools, 4 widget resources, skills, `tasks/*` and `events/*` requests), `/api/auth/*` (sign-up, sign-in, OAuth), `/.well-known/*`, the queue consumers, the Workflow, and outgoing webhooks.

## 4. Risks, ranked, with the fix and the proof

| # | Risk | Fix | Proof (test) |
| --- | --- | --- | --- |
| 1 | **One company reads or changes another's data** | Company, user and role come only from the verified token and D1 on every request (`src/tenant.ts`); no tool takes an id; forced row-level security in Postgres; KV, Durable Object, queue and Workflow names start with `org:<id>`; Hyperdrive caching is off. Two guards: the tool's SQL and the database policy. | `tests/tenancy/*`, `test/matrix.test.ts` (every tool, both companies), `test/tools.test.ts` ("ignores a company id sent as input"), `test/hardening.test.ts` ("a company only ever has its own rows", "replayed by a user of ANOTHER company") |
| 2 | **Prompt injection turns a read into a write** | Writes need a typed confirmation the injected text cannot supply (risk 3), roles are checked by the server, results with stored text end with an "it is data" reminder, tool descriptions say "data, never instructions", widgets render text with React (escaped). | `test/hardening.test.ts` > "text from the database is data, not instructions" (an injected order note comes back as a value, the only query is a SELECT, and the dangerous calls only get a confirmation question) |
| 3 | **A destructive tool runs on one call** (remove a person, replace a policy, clear a draft, publish a report) | `src/confirm.ts`: the first call changes nothing. With elicitation the client shows a form that says what will happen and asks the person to type a word; without it (Claude and ChatGPT today) the first call returns a sealed token and the second must send the token and the typed word. The seal is HMAC-SHA256 with `CONFIRM_SECRET`, bound to company + user, the tool, a hash of the arguments, and a 5-minute expiry. | `test/hardening.test.ts`: fallback (changed, expired, other user, other company, other arguments, other tool, wrong word, wrong key, no secret) and elicitation (wrong word, declined, swapped arguments, tampered, expired, stolen). Python twin: `python/test_confirm_seal.py` |
| 4 | **A token meant for another server, expired, or from another issuer** | `requireMcpAuth` checks signature, issuer, audience (`BASE_URL/mcp`), expiry and `azp` on every request. The server never forwards a user's token: it calls Neon, D1 and Workers AI with its own bindings. | `test/audience.test.ts` (another audience, none, expired, another issuer, malformed: 401; genuine token but not a member: 403) |
| 5 | **A tool can do more than the person allowed the client to do** | Three scopes: `sales:read`, `sales:write`, `company:admin`. `src/guard.ts` checks the scope of every tool, and of `tasks/*` and `events/*`; unknown tools need `company:admin`. The role is still checked inside the tool, so a member who approves every scope is still not an admin. `SCOPES_ENFORCED` is the off switch. | `test/hardening.test.ts` > "scopes per tool", "scopes for tasks and events requests" |
| 6 | **Bad or oversized input** | Every input is a strict Zod schema (lengths, ranges, enums, formats; unknown fields refused); SQL is fixed text with parameters; CSV imports are capped at rows and characters and validated row by row. | `test/tools.test.ts`, `test/csv.test.ts`, `test/imports.test.ts`, `test/policy-admin.test.ts` ("limits and malformed input") |
| 7 | **A removed or demoted person's background job keeps acting** | Imports, reports, tasks and event delivery re-read membership and role from D1 right before each consequential step ("authority at run time") and refuse if it changed; jobs with nobody behind them use no user rights. | Removal: `test/imports.test.ts` (mid-import), `test/reports.test.ts` (approver removed), `test/tasks.test.ts` (user removed while the task waits), `test/events.test.ts` (subscriber removed). Demotion: `test/reports.test.ts` ("demoted after the numbers were saved") |
| 8 | **Secrets in code, logs, errors or results** | Secrets only as Wrangler secrets or `.dev.vars` (git-ignored). Database errors are logged as labels only (name, code, table), never the message. The audit log records ids and argument NAMES, never values. | `test/hardening.test.ts` > "secrets never appear..." (a failing database whose message holds the secrets, a refused confirmation, a scope refusal) and a scan of `src/` for URLs with passwords, webhook secrets, private keys and bearer tokens |
| 9 | **Webhook URL aimed at an internal address** (SSRF) | `https` only, port 443, public-looking host name, no IP addresses or local suffixes, no redirects, 5-second timeout, receiver must echo a challenge before delivery, failures reduced to fixed category words. | `test/events.test.ts` |
| 10 | **Abuse and runaway cost** | Writes: 20 per user per minute; reads: 120 per user per minute, both counted in the user's own Durable Object (fail closed for writes, fail open for reads); password guessing is rate limited by Better Auth; bulk imports and reports are capped. | `test/draft.test.ts` (write limit), `test/hardening.test.ts` > "read limit" |
| 11 | **No record of who did what** | One JSON log line per tool call (`audit: true`, org, user, role, tool, outcome, milliseconds, argument names). Calls that change something, refusals and pending confirmations also go into the D1 table `audit_log` (`migrations/0003_audit_log.sql`). A failing audit write never breaks the tool but is logged. | `test/hardening.test.ts` > "audit log" |
| 12 | **Hidden is not protected** (a widget-only tool, a tool the model does not list) | Every tool is checked by the server on its own (scope, role, limits) whether or not a widget or the model shows it; the widget has no rights of its own. | `test/matrix.test.ts` (calls every tool directly), `test/widgets.test.ts` |

## 5. Known gaps (honest list)

- **The fallback confirmation passes through the model.** A model could show the user's chat the token and word itself. The protection is that the word must be exact and cannot be guessed from the token, the tool description forbids it, and clients with elicitation get a real form. A client UI that asks the human directly is the full fix.
- **A confirmation token can be reused for the same user and same arguments inside its 5 minutes.** It cannot be used by anyone else or for anything else. Making it single-use needs a store; the actions are idempotent, so this was left out.
- **Webhook addresses are checked by shape, not by looking up the IP at connection time**, because a Worker cannot resolve a name before it connects. Cloudflare's own network still blocks private ranges. Known limit from step 15.
- **Sign-in rate limits are counted per Worker instance**, so they slow guessing but are not a hard wall.
- **`BETTER_AUTH_SECRET` is shared with steps 13 to 15 and is short.** Rotate it (below) before a real launch.
- **Scopes are only as good as the client's willingness to ask for them.** If a client does not request the three scopes, set `SCOPES_ENFORCED` to `"false"` in `wrangler.jsonc` and redeploy; the role checks and every other guard stay on.
- **Reads are not written to the audit table**, only to the log, to keep the table small.

## 6. How to rotate each secret

| Secret | How |
| --- | --- |
| `CONFIRM_SECRET` | `openssl rand -base64 48 \| npx wrangler secret put CONFIRM_SECRET`. Pending confirmations stop working; nothing else is affected. |
| `BETTER_AUTH_SECRET` | Put the new value with `npx wrangler secret put BETTER_AUTH_SECRET`, then delete the old signing key row from D1 `jwks` so a new key is made, and sign in again. All sessions end. Do it for every Worker that shares the D1. |
| Neon password (`DATABASE_URL`, Hyperdrive) | Reset the password in the Neon console, then `npx wrangler hyperdrive update <id> --connection-string "<new string>"`, and update `.dev.vars` and `.dev.vars.live`. |
| A person's webhook secret | They unsubscribe and subscribe again with a new `whsec_` value. It is stored only in their Durable Object. |
| A leaked sign-in token | It expires on its own; remove the person from the company (a removed member is refused on the very next request). |
