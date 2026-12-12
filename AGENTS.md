# AGENTS.md

Guidance for AI agents working in this repository. Read it before making changes.

## What this repo is

**Build and Sell MCP Apps: The CCDV-F Bootcamp Part I** — a Panaversity bootcamp that teaches remote MCP servers on Cloudflare Workers, step by step, for the fictional client **Stockroom**. This checkout is the learner's fork (`tariqjamil-bwp/learn-mcp-bootcamp`), not the upstream bootcamp repo (`panaversity/learn-mcp`). The learner is the FDE; the steps build Stockroom's sales assistant.

- Each `step-NN-*` folder is a **standalone** project with its own `package.json`, `node_modules`, Wrangler config and lockfile. There is no root workspace. Run commands from inside the step folder, never the repo root.
- Each step copies the previous step's code forward (skip `README.md`, `NOTES.md`, `node_modules/`, `.wrangler/`, `dist/`, `.dev.vars`) and renames its Worker to `learn-mcp-step-NN`. Never import code across step folders.
- From step 05, each step gets its **own Neon branch** (`step-NN`) and its **own D1 database**; never share either with an earlier step, or a later migration breaks a step still being graded.
- Milestone **project defences** are required at steps 04, 08, 10, 15, 18 and 21 (a short recording explaining one tool and one tenant-isolation decision).
- Call the program a **bootcamp**, not a course/workbook/lab. "Lab" means a book exercise. Book links must use the second edition, `agentfactory.panaversity.org`, and chapters 12–20 only.

## Hackathon context (stored invitation)

This fork is a submission to **Pakistan's First FDE Hackathon: Build and Sell MCP Apps**.

- **Deadline:** Sunday **13 December 2026, 11:59 PM PKT**. Started 27 November 2026.
- **Submit:** the fork URL once via https://forms.gle/u1m8F7UjDJxk3J9M6. Work is judged from the fork: code, `step-NN-done` tags, `NOTES.md` and `claude.png` / `chatgpt.png` screenshots.
- **Never open a pull request against `panaversity/learn-mcp`.** Questions go in upstream issues, never submissions.
- **Selection** is on merit: working features, security, the learner's ability to defend their own code, and business value. Quality beats quantity; an outstanding partial submission beats a rushed complete one.
- The full announcement is stored as [`docs/fde-hackathon.md`](docs/fde-hackathon.md) and summarized in the root `README.md`.

## Current state (verify before trusting)

- Steps 00–05 are built, committed, tagged `step-00-done` … `step-05-done`, and recorded in the submission form (last completed step: 05).
- **Step 06 is uncommitted work in progress**, copied from step 05 and renamed (only the MCP server name in `src/mcp.ts` differs in code). It does **not** yet have Hyperdrive, row-level security, `list_orders`, `get_sales_summary` or `create_order`; there is no `NOTES.md`. `npm test` passes 51 inherited tests.
- Verified step 06 setup gaps (2026-12-11):
  - Its own Neon branches are configured: `.dev.vars` (development) and `.dev.vars.live` (production) point at distinct step-06 hosts, not step 05's.
  - **All stored Neon connection strings are currently rejected** (`password authentication failed for user 'neondb_owner'`) for both step 05 and step 06, dev and live. Reset the Neon password and update the four env files before step 06; assume step 05's live tools fail until its `DATABASE_URL` secret is re-put.
  - `learn-mcp-step-06-auth` D1 does **not** exist yet (only the step-04 and step-05 D1s do); `wrangler.jsonc` still has the `TODO-create-step-06-d1-database` placeholder.
  - No Hyperdrive config exists yet, and `wrangler.jsonc` has no `hyperdrive` binding.
- Steps 07–21 contain only the bootcamp `README.md`; no code exists there yet.
- `node_modules` in steps 02–05 is incomplete (no `.bin`, so `vitest`/`wrangler` are “command not found”). Run `npm install` in a step before testing it. Steps 01 and 06 are installed; step 01 passes 2/2 tests and type-checks, step 06 passes 51 inherited tests.
- `step-01-hello-world/python/` and `step-02-tool-design/python/` are local Python study twins. They are git-ignored and are **not** deployed or submitted; the TypeScript `src/` version is the deliverable.

## Commands

```bash
cd step-NN-<name>
npm install
npm run dev        # wrangler dev; MCP endpoint at http://localhost:8787/mcp
npm test           # vitest run, inside workerd
npm run typecheck  # wrangler types && tsc (noEmit via tsconfig)
npm run deploy     # only when the learner explicitly asks
```

- **One test:** `npx vitest run test/tools.test.ts -t "test name"`.
- Tests use `@cloudflare/vitest-plugin` and run in the Workers runtime. Neon is replaced by a mocked `src/db.ts`, so tests need no database or network.
- Steps 05–06 data scripts: `npm run migrate`, `npm run check:db` (PGlite, no Neon needed), `npm run seed -- <company id>`. The `:live` variants (`migrate:live`, `seed:live`) read `.dev.vars.live`.
- D1 auth schema: `npx auth@latest generate`; create/apply with `npx wrangler d1 create learn-mcp-step-NN-auth` and `npx wrangler d1 migrations apply learn-mcp-step-NN-auth --local` (then `--remote`).
- Python study twins: `cd step-NN/python && uv sync && uv run pytest -q`.

## Environment quirks on this machine

- Use `HOST=localhost npx @modelcontextprotocol/inspector`. This machine sets `HOST=localhost.localdomain`, which makes the Inspector page fail with `crypto.randomUUID is not a function`.
- Node's default 250 ms per-address fetch timeout is too short for this learner's Neon host. The data npm scripts already pass `--network-family-autoselection-attempt-timeout=5000`; add the same flag to ad-hoc `node` commands that reach Neon.

## Environment (verified 2026-12-11)

Re-check this when a step needs a new tool, and update the table.

| Tool | Version | Location |
| --- | --- | --- |
| OS | openSUSE Leap 16.1 | — |
| Node | 24.22.3 | `/usr/bin/node` |
| npm | 11.19.1 | `/usr/bin/npm` |
| git | 2.53.1 | `/usr/bin/git` |
| gh | 2.100.0 | `/usr/bin/gh` — installed, but never use it to push or open PRs |
| uv | 0.11.12 | `~/.local/bin/uv` |
| Python | 3.13.13 | `/usr/bin/python3` |
| ruff | 0.16.9 | `~/.local/bin/ruff` |
| Wrangler | 4.169.1 | each step's `node_modules/.bin` (use `npx wrangler` from that step) |
| TypeScript | 7.0.2 | each step's `node_modules/.bin` (type-check only) |
| Vitest | 5.1.2 | each step's `node_modules/.bin` |

## Layout gotchas

- `auth.ts` in a step root is **CLI-only config** for `npx auth@latest generate`; the running Worker imports `src/auth.ts`. Edit the `src/` file.
- `migrations/` holds the D1 auth schema. `db/migrations/` holds the Neon business schema (steps 05+), applied by `npm run migrate`.
- `worker-configuration.d.ts` is generated by `wrangler types`; never hand-edit it.
- `.dev.vars` holds local secrets (ignored); `.dev.vars.live` points at the graded Neon database and holds only `DATABASE_URL` (ignored); `.dev.vars.example` is committed with placeholders. Never commit real secrets.
- Each step sets its own `compatibility_date` and adds no `nodejs_compat` flag; Node compatibility is on by default from 2026-08-04.

## Stack and architecture rules

- **TypeScript strict**, ES modules, `async`/`await`. No `any` without a comment explaining why. Validate every tool input with Zod and keep schemas tight.
- **MCP:** Streamable HTTP at `/mcp`, using Cloudflare's stateless `createMcpHandler` from `agents/mcp/server`, created once at module level. Never use the deprecated `McpAgent` class or the HTTP+SSE transport. Target spec **2026-07-28**: no protocol sessions, no `initialize` handshake, no Sampling/Roots/Logging; use OpenTelemetry for logs and traces.
- **Portability:** must work in Claude (claude.ai/Desktop) and ChatGPT. Use only standard MCP and MCP Apps APIs; no `window.openai` or other client-specific calls.
- **Tenancy:** the company (`orgId`), user and role come only from the verified token/request. Re-read membership and role from D1 on every request; never trust a role captured earlier. No tool, resource or prompt takes a company or user id. Prefix KV/Durable Object keys with `org:<orgId>:...`; every business row carries `org_id`.
- **Data stores:** Workers KV for small, stale-tolerant data (notes, steps 02–04); D1 for auth only; Neon Postgres as the business source of truth (Hyperdrive + forced RLS from step 06); pgvector on Neon from step 08; Durable Objects / Queues / Workflows from steps 11–13. Never keep data in Worker memory between requests.
- **Tools:** correct annotations (`readOnlyHint`, `destructiveHint`, etc.), structured content plus a short text summary, paginated/small responses, clear recoverable errors. Confirm destructive or money-spending actions through elicitation with a sealed `requestState` (steps 16 and 20).
- **Clarity over cleverness:** this is teaching code. Short comments should explain *why*, not *what*. Pin dependency versions.

## Standing instructions from the learner

These override convenience. Follow them unless the learner explicitly changes them in the moment.

1. **Coach, don't implement.** The learner writes the code. Explain, review, hint and debug; short snippets that illustrate an idea are fine, but never hand over a whole finished step or a solution to paste. They must be able to defend every line.
2. **Never do Git.** Do not run `git commit`, `git tag`, `git push`, `gh pr`, or open any PR. The learner reviews and does all Git work in GitHub Desktop. Never open a PR against `panaversity/learn-mcp`; their work stays in `tariqjamil-bwp/learn-mcp-bootcamp`.
3. **Start each session by asking** which step they are on and what is already done.
4. **Ask for their plan before they code.** After they code, review for bugs, security issues and tenant leaks.
5. **Treat cross-tenant data leaks as the top risk.** Raise anything that could expose one company's data to another.
6. **Follow the current step's `README.md`.** If a requirement is unclear, ask them to check it rather than guessing.
7. **End-of-step check:** Worker named `learn-mcp-step-NN`; `claude.png` and `chatgpt.png` saved in the step folder; `NOTES.md` starts with the live `/mcp` URL; no secrets committed. Then remind them to commit, tag `step-NN-done` and push.
8. **Quiz them** on why the code works as it does; judges will ask them to defend it.
9. **Keep answers short, practical and in plain English.**
10. **Secrets:** `.dev.vars` only (git-ignored); commit `.dev.vars.example` with placeholders. Remind them to crop private details out of screenshots, because the fork is public.

Also:

- Do not edit bootcamp-owned files (`README.md`, `SUBMITTING.md`, step `README.md` files, `.claude/skills/`) unless the learner explicitly asks; fork syncs will conflict. Learner write-ups go in the step's `NOTES.md`.
- Use the vendored `.claude/skills/` (`build-mcp-server`, `build-mcp-app`, `build-mcpb`) when advising; do not edit them.
- Run `npm test` and `npm run typecheck` when reviewing a step. From step 07 on, keep the cross-tenant tests passing.

## References

- `SUBMITTING.md` — tagging, secrets, defence recordings, rubric, submission form.
- `docs/panaversity-ai-method.md` — the learner's five-step workflow.
- `docs/agent-factory-stack.md` — why this stack, and the step mapping.
- `docs/fde-hackathon.md` — full hackathon announcement.
- Each step's `README.md` — what to build, book lessons, prompts and checklist.
