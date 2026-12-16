# Step 00: Readiness check notes

Checked on 2026-11-29 (Linux, openSUSE).

## Tool versions

| Tool | Version | OK? |
| --- | --- | --- |
| node | v24.22.1 | ✅ (24 or later) |
| npm | 11.19.1 | ✅ |
| git | 2.53.0 | ✅ |
| npx wrangler | 4.169.1 | ✅ (logged in to Cloudflare) |
| gh | 2.100.0 | ✅ (logged in to GitHub) |

## Accounts and setup

- [x] Fork `tariqjamil-bwp/learn-mcp-bootcamp` (public, fork of `panaversity/learn-mcp`), cloned locally
- [x] Claude Desktop installed, working in a Claude project with this folder
- [x] Bootcamp skills present in `.claude/skills/` (build-mcp-server, build-mcp-app, build-mcpb)
- [x] Claude account
- [x] ChatGPT account (still to confirm the plan can add a custom MCP server)
- [x] Cloudflare account, `wrangler login` done
- [x] Neon account
- [ ] GitHub Desktop: no official Linux build; install shiftkey/desktop (Flathub) or use git in the terminal

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending: commit, tag `step-00-done` and push this file | |
| 2. The terminal | Mostly: versions ✅, `cd` and running commands ✅; env var question: said "no sudo", correct is that `export` only lasts for that shell session (persist via `~/.bashrc` or a `.dev.vars` file) | To read: 14.7 "Where does the key go?", Field guide F0 (environment variables) |
| 3. Reading TypeScript | Not yet (1st try: 0/3, 3b half right). Python is my strong language; retake after reading | To read: 13.6, 14.2, 14.4, 14.5, 14.7 (status codes), 14.8 |
| 4. HTTP, JSON and APIs | Mostly: read curl output correctly (HTTP/2 200, `application/json; charset=utf-8`, `default_branch` = `main`) and Bearer header ✅; missing repo said 401, correct is 404 | To read: 14.7 "What should the client do for each status code?" |
| 5. SQL basics | Not yet on first try; after a walkthrough, correctly traced which rows pass WHERE (orders 10 and 11) and named `orders.customer_id` as the foreign key. Retake after reading | To read: 19.2 (tables, rows, keys), 19.3 Blocks 2 and 3 (JOIN, GROUP BY) |
| 6. Keeping secrets safe | Mostly: leaked key → rotate first ✅; local file said `.env`, correct is `.dev.vars` (and `wrangler secret put` in production). `.gitignore` ignores `.dev.vars` ✅ | To read: Field guide F1 "The words you will meet" (`.dev.vars`), F6 "Secrets" |
| 7. Working with Claude in a Claude project | Mostly: project set up with local folder and fork ✅; started a new thread and ran the `build-mcp-server` skill ✅: it answered a remote server over Streamable HTTP at `/mcp` (stdio and MCPB ruled out, since claude.ai and ChatGPT can't launch a local process), with no files edited; Claude's reported permissions did not fully match my settings, so I'm tightening permission mode and unused connectors (an instruction is not a permission) | To read: 12.3 "How do I read a plan?", 12.8 "Practice: permissions, and a plan" |

## Open items before Step 01

- Read lessons 19.2 and 19.3 (SQL).
- Read Field guide F0, F1 and F6

## Reflections

This step showed me what I already know (Git, terminal, HTTP) and what I don't yet (reading TypeScript, SQL). Knowing that early lets me plan my reading before the steps that need it.

## Reflections

This step showed me what I mostly already know (Git, terminal, HTTP) and what I don't yet (reading TypeScript, SQL). Knowing that early lets me plan my reading before the steps that need it.