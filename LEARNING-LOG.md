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

## 4. Secrets and environment variables

- **Locally:** a Worker reads secrets from `.dev.vars` in the step folder (not `.env`, which is the Python habit). `.gitignore` keeps it out of git; commit `.dev.vars.example` with placeholders. (Step 00)
- **In production:** `npx wrangler secret put NEON_URL` stores it encrypted at Cloudflare. (Step 00)
- **In code:** `env.NEON_URL` (like `os.environ["NEON_URL"]`). (Step 00)
- **Leaked a key?** Rotate first: make a new key and revoke the old one. Deleting the commit isn't enough on a public repo. (Step 00)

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

## 10. MCP Apps and UI

_(From Step 09.)_

## 11. Background work (Durable Objects, Queues, Workflows)

_(From Steps 11 to 14.)_

## 12. Security

- **Step 04 review of the auth setup:** (1) the `/mcp` wall checks signature, issuer, audience and the `azp` claim; a forged or malformed bearer gets 401 (tested). (2) CIMD fetch: https only, no IP/localhost/`.internal`, no redirects, 5 s timeout, and the body is read in pieces and stopped at 64 KB. (3) Password guessing: Better Auth rate-limits only in "production mode", which Workers don't report, so I switched `rateLimit` on and set the IP header to `cf-connecting-ip` (without an IP it skips limiting). It counts in memory per Worker instance, a speed bump, not a wall. (4) Change notifications from one company's write would reach every open listener in the Worker, including other companies, so I removed them. (Step 04)
- An instruction isn't a permission. Telling Claude "never push" doesn't stop it technically; permission mode, folder access and connected accounts do. Give least access. (Step 00)

## 13. Testing and observability

_(Step 17 adds the rest.)_

- **Test an auth wall without a real login** (Step 04): call the MCP handler directly inside `runAs(identity, ...)` for tool tests, and call the Worker's `fetch` with bad bearer tokens for the 401 wall. Put test-only secrets in the `miniflare.bindings` of `vitest.config.ts` so tests run on a fresh clone. Load the SQL with `import sql from "x.sql?raw"` and apply it with `env.DB.exec`. (Step 04)
- **Prove a test can fail** (Step 04): I switched the rate limit off, saw the 429 test fail, then switched it back. A test that can't fail proves nothing. Python: `monkeypatch` the setting and watch `pytest` go red.
- **Mock the network** (Step 04): `vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(...))` for the CIMD fetch tests (redirect, oversize), like `unittest.mock.patch("requests.get")`.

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
