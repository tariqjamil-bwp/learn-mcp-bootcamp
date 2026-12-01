# Learning Log

My topic-wise learning log for the CCDV-F Bootcamp Part I (Stockroom). It grows with every step. Each entry is tagged with the step where I learned it, and gives a Python equivalent where one helps, because Python is my strong language.

Per-step results stay in each step's `NOTES.md`. This file is the cross-step reference I revise from.

## Topics

1. [TypeScript (through Python)](#1-typescript-through-python)
2. [HTTP, JSON and APIs](#2-http-json-and-apis)
3. [SQL and databases](#3-sql-and-databases)
4. [Secrets and environment variables](#4-secrets-and-environment-variables)
5. [Terminal and shell](#5-terminal-and-shell)
6. [Git and GitHub](#6-git-and-github)
7. [MCP concepts](#7-mcp-concepts)
8. [Cloudflare Workers and Wrangler](#8-cloudflare-workers-and-wrangler)
9. [Auth and multi-tenancy](#9-auth-and-multi-tenancy)
10. [MCP Apps and UI](#10-mcp-apps-and-ui)
11. [Background work (Durable Objects, Queues, Workflows)](#11-background-work-durable-objects-queues-workflows)
12. [Security](#12-security)
13. [Testing and observability](#13-testing-and-observability)
14. [Working with Claude](#14-working-with-claude)
15. [Business and billing](#15-business-and-billing)
16. [Mistakes I made (and the fix)](#16-mistakes-i-made-and-the-fix)

---

## 1. TypeScript (through Python)

| TypeScript | Python | Meaning | Step |
| --- | --- | --- | --- |
| `z.object({ sku: z.string().min(1) })` (Zod) | `class Input(BaseModel): sku: str = Field(min_length=1)` (Pydantic) | A schema that validates input | 00 |
| `z.number().int().positive()` | `int = Field(gt=0)` (strict) | Must be a whole number above 0; `2.5` fails | 00 |
| `Input.safeParse(raw)` returns `{ success, data \| error }` | `try: Input.model_validate(raw) except ValidationError:` | `safeParse` never throws; you check `success` | 00 |
| `!x` | `not x` | Logical not | 00 |
| `` `${n} on hand` `` | `f"{n} on hand"` | String interpolation | 00 |
| `async function f(): Promise<T>` | `async def f() -> T` | A function that can `await` | 00 |
| `await fetch(url)` | `await client.get(url)` (httpx) | Wait for **this** call's result (not for other work) | 00 |
| `(await res.json()) as { onHand: number }` | `res.json()["onHand"]` | Parse a JSON body; `as` is a type hint, not a check | 00 |
| `export default { fetch(request, env, ctx) {...} }` | a FastAPI app's single route handler | The Worker's entry point for every HTTP request | 01 |
| `satisfies ExportedHandler<Env>` | a type check like `mypy` against a Protocol | Checks the shape without changing the type | 01 |
| `Promise.all(list.map(...))` | `asyncio.gather(*[...])` | Run many async calls at once | 01 |
| `raw: unknown` | `raw: object` | "Could be anything, validate before use" | 00 |
| `Array.isArray(raw) ? raw[0] : raw` | `raw[0] if isinstance(raw, list) else raw` | Narrow `string \| string[]` to one string | 03 |
| `arr.map(n => ({ uri: ... }))` | `[{"uri": ...} for n in arr]` | Turn a list into a list of objects | 03 |
| `const x = cond ? a : b` | `x = a if cond else b` | Ternary expression | 03 |

**Key idea (Step 00):** a function call that returns a `Promise` gives you the promise straight away. Forgetting `await` gives you the promise, not the response (like getting `<coroutine object>` in Python).

## 2. HTTP, JSON and APIs

- **Parts of a request:** method, URL, headers, body. **Response:** status code, headers, body. (Step 00)
- **Status codes** (Step 00):
  - 2xx worked (200 OK). Only these make `res.ok` true.
  - 401 Unauthorized: "I don't know who you are" (no or bad token).
  - 403 Forbidden: "I know you, but you aren't allowed."
  - 404 Not Found: "nothing at this address". It's a real answer from the server, **not** a network failure. GitHub also returns 404 for private repos you can't see.
  - 5xx: the server broke.
  - A true network failure has **no** status code: `fetch` throws.
- **`Authorization: Bearer <token>`** carries an access token that proves who you are; the server checks it before answering. Claude and ChatGPT send one to my MCP server from Step 04. (Step 00)
- **`content-type: application/json`** means the body is JSON. (Step 00)

## 3. SQL and databases

- **Primary key:** uniquely identifies a row in its own table (`customers.id`). (Step 00)
- **Foreign key:** a column pointing at another table's primary key (`orders.customer_id` → `customers.id`). (Step 00)
- **Order a query runs in:** `FROM`/`JOIN` → `WHERE` (filters rows) → `GROUP BY` + aggregates like `SUM` → `HAVING` (filters groups) → `SELECT`. (Step 00)
- `WHERE` removes rows **before** grouping, so a customer whose orders all fail the filter disappears from the result. (Step 00)
- pandas equivalent: `merge` = JOIN, `df[df.total > 100]` = WHERE, `groupby().sum()` = GROUP BY + SUM. (Step 00)
- **Why a database server, not KV** (Step 05): KV stores one value per key. Sales questions are joins, filters and totals, which SQL answers exactly. Neon is serverless Postgres; the notes in KV are gone. Python: `sqlite3`/SQLAlchemy against Postgres instead of a `dict`.
- **First normal form (1NF)** (Step 05): one value per cell, and a key for each row. My flat sheet had cells like `'Tea 500g, Sugar 1kg'` (a list stuffed into a string). Fix: one row per product on an order, key `(order_no, product_name)`. Python: a `list` inside one dict value vs one dict per item.
- **Second normal form (2NF)** (Step 05): in a table with a composite key, every other column depends on the WHOLE key. The city needs only `order_no`; the category needs only `product_name`. Fix: `orders_2nf`, `products_2nf`, `order_lines_2nf`. Python: a dict keyed by `(order_no, product)` where some values only depend on `key[0]`.
- **Third normal form (3NF)** (Step 05): no column depends on another non-key column. `order_no -> customer_email -> name, city`: name and city describe the customer, so they move to `customers`. Categories become their own table too. Each fact is stored once.
- **Three anomalies of the flat table** (Step 05): *update* (change one copy of the city, the others stay old: Ali Traders had Lahore and Islamabad), *insert* (cannot record a new product until someone buys it), *delete* (cancelling Okara's only order erased both the customer and the Gift Hamper product). I ran each one in `BEGIN ... ROLLBACK` so nothing was saved.
- **A copy on purpose** (Step 05): `order_items.unit_price` repeats the catalogue price, which breaks 3NF deliberately: the price charged must not change when `products.list_price` changes. Query `price_vs_list` shows the difference (rice: list 1950, charged 1850 or 1950).
- **Composite keys with the company** (Step 05): every primary key starts with `org_id`, e.g. `(org_id, order_id)`, and every foreign key includes it: `FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)`. Postgres itself then refuses an order of company A that points at a customer of company B (I tested this).
- **Constraints enforce the rules** (Step 05): `NOT NULL`, `CHECK (quantity > 0)`, `UNIQUE (org_id, email)`. Python: Pydantic validators that live in the database, so every caller obeys them.
- **Migrations** (Step 05): numbered `.sql` files in `db/migrations/`, run in order, once each. My runner records the file name in `public.schema_migrations` and runs each file in one transaction (`BEGIN`/`COMMIT`, `ROLLBACK` on error). A `DO $$ ... RAISE EXCEPTION ... $$` block at the end of a data move checks that totals match, so a migration that loses data fails loudly.
- **Fixed SQL with parameters** (Step 05): the ten questions are SQL I wrote. Values go in `$1..$4` (company, from, to, limit), never inside the text. Python: `cursor.execute("... WHERE org_id = %s", (org,))`, never an f-string. `WITH p AS (SELECT $1::text AS org, ...)` puts all parameters in one place and gives them types.
- **Postgres details I met** (Step 05): `numeric` comes back as a string in JS, so I cast sums with `::float8`; `LIMIT` cannot read a column, so `LIMIT (SELECT lim FROM p)`; `ON CONFLICT (org_id, email) DO NOTHING` makes an insert safe to repeat; `GENERATED ALWAYS AS IDENTITY` is the auto-increment id.
- **Neon** (Step 05): a branch is a copy-on-write copy of a database; each branch has its own host (`ep-...`). The pooled host and the `@neondatabase/serverless` driver work from Workers over HTTPS (`neon()`) or WebSocket (`Pool`). In Node the Pool needs the `ws` package.
- **PGlite** (Step 05): real Postgres compiled to WebAssembly, in memory. `npm run check:db` uses it to run all migrations and queries with no Neon account.

## 4. Secrets and environment variables

- **Locally:** a Worker reads secrets from `.dev.vars` in the step folder (not `.env`, which is the Python habit). `.gitignore` keeps it out of git; commit `.dev.vars.example` with placeholders. (Step 00)
- **In production:** `npx wrangler secret put NEON_URL` stores it encrypted at Cloudflare. (Step 00)
- **In code:** `env.NEON_URL` (like `os.environ["NEON_URL"]`). (Step 00)
- **Leaked a key?** Rotate first: make a new key and revoke the old one. Deleting the commit isn't enough on a public repo. (Step 00)
- **Two secrets in Step 05** (Step 05): `DATABASE_URL` (the Neon string, includes the password) and `BETTER_AUTH_SECRET`. Locally both go in `.dev.vars`; in production `wrangler secret put`. `wrangler secret list` shows names only, never values.
- **Pipe a secret in, never print it** (Step 05): `openssl rand -base64 32 | npx wrangler secret put BETTER_AUTH_SECRET`, and `node --env-file=.dev.vars.live -e "process.stdout.write(process.env.DATABASE_URL)" | npx wrangler secret put DATABASE_URL`. The value never appears on screen or in history.
- **A second env file for the graded database** (Step 05): `.dev.vars.live` is ignored because `.gitignore` has `.dev.vars.*`. Prove it with `git check-ignore -v <path>`. `node --env-file=A --env-file=B`: the later file wins; I load only the live file for live commands, so the dev string can never be used by mistake.
- **A host name is not a secret, a connection string is** (Step 05): the host `ep-...neon.tech` is fine to share; the `user:password@` part is not.

## 5. Terminal and shell

- `export X=dev` lasts only for that shell session and the programs it starts. A new terminal is a new process and doesn't see it. It isn't about sudo or root. To keep it, add it to `~/.bashrc`, or for a project use a file the tool loads (`.dev.vars`). (Step 00)
- `npx <tool>` runs a package's command, downloading it the first time. (Step 00)
- **Testing with the MCP Inspector** (Step 01). The Inspector is a web page that acts like Claude: it connects to my server and lets me call tools by hand.
  1. Terminal 1: `cd step-01-hello-world` then `npm run dev` (server at `http://localhost:8787/mcp`). Leave it running.
  2. Terminal 2: `HOST=localhost npx @modelcontextprotocol/inspector`
  3. Open the exact link it prints (`http://localhost:6274?MCP_INSPECTOR_API_TOKEN=...`).
  4. Server card: Streamable HTTP, URL `http://localhost:8787/mcp`, turn it on → **Tools** → pick a tool → Run.
  5. Ctrl+C in both terminals when done.
- **Why `HOST=localhost`** (Step 01): my openSUSE sets the env var `HOST=localhost.localdomain`. The Inspector reads `HOST` and serves itself on that name. Browsers only allow `crypto.randomUUID` on secure addresses (https or exactly `localhost`), so the page failed with "crypto.randomUUID is not a function". Setting `HOST=localhost` for that one command fixes it. Check with `echo $HOST`.
- **`curl` worked but Node `fetch` timed out** (Step 05): Node tries each IP address for only 250 ms by default (`autoSelectFamily`). From Pakistan to Ohio the round trip is longer, so every try timed out. `--network-family-autoselection-attempt-timeout=5000` fixed it. Use `curl -w "%{remote_ip} %{http_code}\n"` and `getent ahostsv4 <host>` to see which address answers. (Step 05)
- `printf 'A=%s\n' "$(cmd)" >> file` appends a line; `cmd1 | cmd2` feeds cmd1's output to cmd2. (Step 05)

## 6. Git and GitHub

- My fork: `tariqjamil-bwp/learn-mcp-bootcamp`, a fork of `panaversity/learn-mcp`. Never open PRs to the main repo. (Step 00)
- Each finished step is committed, tagged `step-NN-done` and pushed. (Step 00)
- **Lightweight vs annotated tags:** `git tag name` makes a lightweight tag. `git push --follow-tags` only pushes **annotated** tags (`git tag -a name -m "msg"`), so push a lightweight tag with `git push origin name`. (Step 00)
- I commit, tag and push myself. Claude never does. (Step 00)

## 7. MCP concepts

- **Deployment models:** local stdio (the client starts the process on the same machine), MCPB (a bundled local server for files and desktop apps), remote HTTP (reached over the internet). claude.ai and ChatGPT can't start a process on my machine, so this bootcamp builds a **remote server, Streamable HTTP at `/mcp`**. (Step 00)
- The server uses Cloudflare's stateless `createMcpHandler`, not the deprecated `McpAgent`. (Step 00)
- Tool pattern: one tool per action while the surface stays small. (Step 00)
- **Two lifetimes:** `createMcpHandler(createServer)` is made once at module level; `createServer()` builds a fresh `McpServer` on every request, so no request can see another's data. A test sends 20 concurrent `greet` calls and checks each gets its own name. (Step 01)
- **A tool = name + description + input schema (Zod) + annotations + handler.** It returns `content` (text for the model) and `structuredContent` (data matching `outputSchema`). A bad input returns `isError: true` with a message the model can act on, instead of crashing. (Step 01)
- **Annotations** like `readOnlyHint: true` tell the client a tool changes nothing, so it can run it with less friction. (Step 01)
- **2026-07-28 spec, no handshake:** there's no `initialize` call. Every request carries `_meta` (`io.modelcontextprotocol/protocolVersion`, `clientCapabilities`, `clientInfo`) and the headers `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name`, which must agree with the body. Real clients do this for you; raw curl needs it all. (Step 01)

- **Three primitives, three deciders** (Step 03): the **model** picks tools, the **app or user** picks resources, the **user** picks prompts. Ask "who triggers the call?" to classify a feature. Anything that changes data stays a tool, because resources are read-only.
- **Resource template** (Step 03): `new ResourceTemplate("note://{id}", { list })`. `list` feeds `resources/list` (the picker); the read callback gets `(uri, variables)` and returns `{ contents: [{ uri, text }] }`. Like a Flask route `/note/<id>` plus an index route. An unknown id should raise an error, not return empty text.
- **Prompt** (Step 03): `registerPrompt(name, { argsSchema }, fn)`; `fn` returns `{ messages: [...] }`. The user picks it from a menu. Prompts are rarely used now; skills over MCP (step 10) replace them because the model picks them and any client can read them.
- **List-changed notifications** (Step 03): `handler.notify.resourcesChanged()` only reaches clients with an open `subscriptions/listen` stream on the same handler. A stateless Worker (fresh server per request) rarely has one, so most clients won't see it; calling `resources/list` again always works.

## 8. Cloudflare Workers and Wrangler

- Wrangler 4.169.1, logged in with `npx wrangler login`. Credentials live in `~/.config/.wrangler`, outside the repo. (Step 00)
- **Step 01 scripts:** `npm run dev` (local at `http://localhost:8787/mcp`), `npm run typecheck` (`wrangler types && tsc`), `npm test` (Vitest inside workerd), `npm run deploy`. (Step 01)
- `wrangler types` generates `worker-configuration.d.ts`, the types for `Env` and the runtime. Rerun it after changing `wrangler.jsonc`. (Step 01)
- `@cloudflare/vitest-pool-workers` is deprecated and renamed to `@cloudflare/vitest-plugin` (`cloudflareTest()` in `vitest.config.ts`). In tests, call the Worker with `exports.default.fetch()` from `cloudflare:workers`, and send a `Host` header. (Step 01)
- **Per-request setup and AsyncLocalStorage** (Step 04): `env.DB` only exists while a request runs, so `createAuth(env)` builds the auth object per request. To hand "who is calling" to tool code deep inside the MCP library, `AsyncLocalStorage` keeps one value per request (`store.run(identity, () => handler(...))`, `store.getStore()` anywhere below). Python: `contextvars.ContextVar`.
- **KV `list` is eventually consistent** (Step 04): a new note can take about a minute to show up in `list`, and my `get`/`delete` find notes through the same list. It looked like a bug in Claude ("saved, but the list is empty") and fixed itself. KV suits data that may be a minute stale; business data goes to Neon (step 5). Python: reading a replica that is a little behind the primary.
- **Plain vars vs secrets** (Step 04): `BASE_URL` is a plain `vars` entry in `wrangler.jsonc`; `BETTER_AUTH_SECRET` is a secret (`wrangler secret put`, `.dev.vars` locally). In `wrangler dev`, `.dev.vars` wins over `vars`.
- Why Workers and TypeScript rather than Python: React widgets are TypeScript anyway, so one language avoids writing schemas twice; Better Auth and the agents SDK are JavaScript; the type checker is a free safety net. Python Workers exist (Pyodide) but not every PyPI package works there. (Step 00)
- **Each step has its own D1** (Step 05): `npx wrangler d1 create learn-mcp-step-05-auth`, then `npx wrangler d1 migrations apply learn-mcp-step-05-auth --remote`. If the new Worker shared Step 04's D1 id, Step 05 could change the graded Step 04 data.
- **`wrangler d1 create` offered to edit my config** (Step 05) and added a second, duplicate binding. I kept one `DB` binding with the new id. Always read `wrangler.jsonc` after a tool edits it.
- **Secrets after the first deploy** (Step 05): deploy first, then `wrangler secret put`. The deploy output lists bindings; secrets are listed by `wrangler secret list`.
- **A KV namespace was removed** (Step 05): the `NOTES` binding and its tools are gone; business data is in Neon, sign-in data stays in D1.
- **Mocking a module in workerd tests** (Step 05): `vi.mock("../src/db", () => ({ query: vi.fn() }))` replaces the database with a fake, so the tests can assert which SQL and which company id each tool sends.

## 9. Auth and multi-tenancy

_(Step 04 below; Step 07 adds the rest.)_

- **OAuth for MCP in plain words** (Step 04): the client calls `/mcp` with no token and gets **401** plus a `WWW-Authenticate` header that points to the *protected resource metadata*. That document names the authorization server. The client reads *its* metadata (authorize, token and jwks URLs), sends me to the **sign-in** page, then **consent**, and swaps the result for an access token. Every later `/mcp` call carries `Authorization: Bearer <token>`. Python picture: a Flask `@login_required` that, instead of a login redirect, answers "401, here is where to log in".
- **Better Auth with Kysely and D1** (Step 04): Better Auth is the auth library; D1 is Cloudflare's SQLite. Kysely is a small SQL builder that sits between them (`new Kysely({ dialect: new D1Dialect({ database: env.DB }) })`), like SQLAlchemy Core in front of sqlite3. `npx auth@latest generate` writes the table SQL, which I apply with `wrangler d1 migrations apply` (`--local` first, then `--remote` by hand).
- **JWT access tokens** (Step 04): a signed token the server can check offline against the public keys at `/api/auth/jwks` (signature, issuer, audience = the `/mcp` URL, expiry). Python: `jwt.decode(token, public_key, audience=..., issuer=...)`. It proves *who*; anything that can change should not live in it.
- **Why the role is read from D1 on every call, not kept in the token** (Step 04): a token is frozen until it expires (about an hour). If an admin is demoted or removed, a role inside the token would stay true for that hour. A one-row lookup per request makes removal take effect on the next call. The company id *is* in the token (`https://stockroom/org`, namespaced so it can't clash), but it is checked against the member table each time, so a stale claim only gives a 403.
- **Organizations are tenants** (Step 04): the Better Auth organization plugin gives `organization` and `member` tables with a role per member. One company = one tenant. Each user gets a personal company at first sign-in (creator = `admin`; roles are only `member` and `admin`).
- **Tenant comes from the token, never from arguments** (Step 04): no tool takes `orgId` or `userId`. The server asks `currentIdentity()`. A test lists every tool's input names and fails if one is called org, company, tenant or user id.
- **Per-user KV key prefix** (Step 04): keys look like `org:<orgId>:user:<userId>:note:<time>:<id>`. List and lookup only scan the caller's prefix. Ids must match `[A-Za-z0-9_-]{1,64}`, so a `:` can't point into someone else's key space. Python: a dict keyed by `(org, user)` where you only ever pass your own tuple.
- **CIMD vs DCR** (Step 04): both let a new client (Claude, ChatGPT) introduce itself. *Dynamic Client Registration* = the client POSTs to a register endpoint and the server stores it (open door, needs abuse control). *Client ID Metadata Documents* = the client's id **is an https URL**; the server downloads a small JSON from it (name, redirect URIs). The MCP spec prefers CIMD, but it makes the server fetch URLs a stranger chose, so the fetch needs guards (https only, no IP or localhost, no redirects, timeout, size cap).
- **Isolation: what was and wasn't verified** (Step 04): cross-user and cross-company isolation was reviewed in the code and is covered by automated tests, but it was **not tested live with a second account**, because free Claude accounts cannot add custom connectors. Honest evidence beats a claim.
- **The company id is parameter `$1` in every query** (Step 05): `answer_business_question`, `describe_schema` and `compare_designs` ask `currentIdentity()` and pass `orgId` as `$1`. A test sends `org_id: "zed"` as input while signed in as Acme, and `$1` is still `acme`.
- **The company is in every JOIN too** (Step 05): `JOIN public.order_items oi ON oi.org_id = o.org_id AND ...`. A row of another company can never be reached, even through a wrong foreign key. A static test counts that every table reference has an `org_id` condition.
- **The flat table has no company** (Step 05, decision): `staging.flat_sales` is a shared, made-up sample, the same for everyone and holding no real customer's data. `compare_designs` runs the flat side on it and the normalized side on the caller's own company, and the tool description says so.
- **Seeding my company** (Step 05): `npm run seed:live -- <company id>` copies the demo company's rows, with my `org_id`, joined by `org_id`; it refuses `demo` and odd ids, and running it twice adds nothing. The company id comes from `SELECT id, name FROM organization` in D1.
- **Isolation proven on real Postgres** (Step 05): `npm run check:db` makes a second company, runs all ten questions for both, and fails if either sees the other's rows or if a company that does not exist gets any row.

## 10. MCP Apps and UI

_(From Step 09.)_

## 11. Background work (Durable Objects, Queues, Workflows)

_(From Steps 11 to 14.)_

## 12. Security

- **Step 04 review of the auth setup:** (1) the `/mcp` wall checks signature, issuer, audience and the `azp` claim; a forged or malformed bearer gets 401 (tested). (2) CIMD fetch: https only, no IP/localhost/`.internal`, no redirects, 5 s timeout, and the body is read in pieces and stopped at 64 KB. (3) Password guessing: Better Auth rate-limits only in "production mode", which Workers don't report, so I switched `rateLimit` on and set the IP header to `cf-connecting-ip` (without an IP it skips limiting). It counts in memory per Worker instance, a speed bump, not a wall. (4) Change notifications from one company's write would reach every open listener in the Worker, including other companies, so I removed them. (Step 04)
- An instruction isn't a permission. Telling Claude "never push" doesn't stop it technically; permission mode, folder access and connected accounts do. Give least access. (Step 00)
- **Step 05 review of the database tools:** (1) no SQL from the model: it picks a question name from an enum of ten. (2) Values only as parameters, never joined into the text (a test checks only `$1..$4` exist and no `${`). (3) The company comes from the verified token, never from input. (4) A database error is logged, and the model gets a short safe message (a test checks no host or user name leaks). (5) All tools are `readOnlyHint`. (6) `describe_schema` lists only the five business tables, not `schema_migrations`.

## 13. Testing and observability

_(Step 17 adds the rest.)_

- **Test an auth wall without a real login** (Step 04): call the MCP handler directly inside `runAs(identity, ...)` for tool tests, and call the Worker's `fetch` with bad bearer tokens for the 401 wall. Put test-only secrets in the `miniflare.bindings` of `vitest.config.ts` so tests run on a fresh clone. Load the SQL with `import sql from "x.sql?raw"` and apply it with `env.DB.exec`. (Step 04)
- **Prove a test can fail** (Step 04): I switched the rate limit off, saw the 429 test fail, then switched it back. A test that can't fail proves nothing. Python: `monkeypatch` the setting and watch `pytest` go red.
- **Mock the network** (Step 04): `vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(...))` for the CIMD fetch tests (redirect, oversize), like `unittest.mock.patch("requests.get")`.
- **Fake the database, check the SQL** (Step 05): with `vi.mock`, `query` records `[sql, params]`. Tests assert the exact SQL of the chosen question and `params[0]` = the caller's company, for two different companies.
- **Static tests on SQL text** (Step 05): every question has `$1..$4` only, only `SELECT`, no `staging.`, and an `org_id` condition per table. Cheap, and they run without a database.
- **A real-database test without a server** (Step 05): `scripts/check-db.mjs` loads the migrations into PGlite and runs the real queries. Node 24 can import `.ts` files directly (type stripping), so the script reuses `src/questions.ts`.
- **The numbers matched on the live server** (Step 05): my local result (Basmati Rice 359,400; October 117,460) equals what Claude reported from the deployed Worker.

## 14. Working with Claude

- One thread per step in the Claude project. (Step 00)
- Start a skill by typing `/` and picking it (for example `build-mcp-server`). (Step 00)
- When TypeScript is unclear, ask: "show me this in Python". (Step 00)

## 15. Business and billing

_(From Step 20.)_

## 16. Mistakes I made (and the fix)

| Step | What I thought | What's right |
| --- | --- | --- |
| 00 | `quantity: 2.5` passes and returns stock | `.int()` rejects it, so validation fails before any request |
| 00 | `await` waits for other parallel operations | It waits for this call's promise to resolve |
| 00 | 404 is a network failure; wait longer | 404 is the server's answer "not found"; a network failure throws |
| 00 | A missing repo gives 401 | 404 (401 means not authenticated) |
| 00 | Local secrets go in `.env` | `.dev.vars` for Workers |
| 00 | A new terminal loses the env var because of no sudo | `export` lasts only for that shell session |
| 00 | `--follow-tags` pushes any tag | Only annotated tags; push a lightweight tag by name |
| 01 | Inspector server URL `localhost:627/mcp` | The dev server is on port **8787**: `http://localhost:8787/mcp` |
| 01 | Ran `npx @modelcontextprotocol/inspector` plainly | On this machine use `HOST=localhost npx @modelcontextprotocol/inspector` |
| 04 | Create the personal company in a "user created" hook | Better Auth made the sign-up session first, so it had no active company. Do it in the **session-create** hook (create the company if none exists, then set `activeOrganizationId` from the member table) |
| 04 | A saved note that is missing from the list is a code bug | KV `list` lags up to about a minute; the key was there (checked with `wrangler kv key list --remote`). Wait and retry |
| 04 | Put the role in the access token | Tokens are frozen until expiry; read the role from D1 every request |
| 04 | `database: {}` (a dummy) is enough for the schema CLI | The CLI inspects the database, so it needs a working `prepare()`; I faked D1 with `node:sqlite` in memory |
| 04 | Better Auth rate-limits by default | Only in production mode, and only if it can see the caller's IP; on Workers switch it on and use `cf-connecting-ip` |
| 05 | Node `fetch` fails, so Neon is blocked | `curl` reached it (HTTP 400); Node's default 250 ms per-address attempt was too short. Use `--network-family-autoselection-attempt-timeout=5000` |
| 05 | The Neon "dev" string I copied was for `dev` | The Connect box had a different branch selected; the host `ep-...` showed it was `step-05`. Pick the branch in the drop-down and compare hosts |
| 05 | `wrangler d1 create` only creates the database | It offered to edit `wrangler.jsonc` and added a duplicate binding. Keep one `DB` binding with the new id |
| 05 | The copied Step 04 config is ready to deploy | It still pointed at Step 04's D1 id, so a deploy would share its auth data. Create a new D1 for each step |
| 05 | `.dev.vars` is copied with the code | It is private and never copied; the new one needs `BETTER_AUTH_SECRET` too (typecheck failed on `env.BETTER_AUTH_SECRET`) |
