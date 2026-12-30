https://learn-mcp-step-14.tj-yazman.workers.dev/mcp

> Status: deployed and live. Report start, status and the 12-month flow work in Claude and ChatGPT. **The Tasks path itself could not be shown live: neither client offered the Tasks extension** (see Client support).

# Step 14: Long-running work with MCP Tasks

## What I built
`generate_sales_report` turns the step 13 Workflow into a standard MCP task. A client that lists the
`io.modelcontextprotocol/tasks` extension gets a **task handle at once**; it then polls `tasks/get`, answers
questions with `tasks/update`, and can stop the job with `tasks/cancel`. A client without Tasks gets a plain
report id and uses `get_report_status` (the step 13 tools are unchanged).

## How it works
- **The task id is the Workflow run's name** (`org_<company>_report_<uuid>`). There is no task table: the state is
  read from the same Neon `reports` row, so any copy of the stateless Worker can answer.
- **The SDK has no Tasks runtime**, so `src/tasks.ts` (`withTasks`) answers the four task requests *before* the
  SDK sees them. The server advertises the extension in `server/discover`.
- **Lifecycle** (report row -> task): running -> `working`; needs_confirmation -> `input_required`;
  awaiting_approval / published -> `completed` (the report is the result); refused / failed / expired -> `failed`
  (fixed sentence as the error); cancelled -> `cancelled`.
- **Progress**: `statusMessage` is "Reading orders: 2 of 5 pages." from the Workflow's page steps.
- **`input_required`**: a report over 12 months (`months` 13 to 36) pauses on `step.waitForEvent("confirm_size")`
  after the plan step counts the orders. The task carries an elicitation form that states the size. The client
  answers with `tasks/update`; we send the event.
- **Cancel**: `terminate()` on the Workflow run first, then the row moves to `cancelled` (only from running or
  needs_confirmation, so a late step can never undo it).
- **Widget**: `TaskStatus` (MCP App) shows a progress bar, then the report; it polls `get_report_status`.
- Migration `0014_report_tasks.sql`: `report_months`, `orders_total`, and two new statuses. No new table.

## Tenant isolation and authority (the part to defend)
- A task id is accepted only if it equals **the run name this company would build**, and the report is then found
  in this company's rows (row-level security). Another company's id, a forged id and a made-up id all give the
  **same error**, so ids cannot be probed.
- `tasks/update` is only for the person who started the task. `answeredBy` comes from the verified token, never
  from the request.
- **Authority at run time**: when the answer arrives the Workflow checks in D1 that the answerer is the starter
  and that the starter is **still a member**. If they were removed while the task waited, the report is refused
  and nothing is read. (Tested: `test/tasks.test.ts`.)
- `tasks/update` and `tasks/cancel` count toward the 20 write calls a minute.

## Decisions I would defend
- "completed" means *the numbers are saved*. Publishing stays a separate, admin-only `approve_report`, so a
  task never publishes by itself.
- Without Tasks support only 12-month reports can start, because only a Tasks client can answer the size question.
- Own queues for this step (`order-imports-step-14`, `-dlq`): a queue has one consumer Worker.

## Client support (honest result of the live test, 30 Dec 2026)
Test: `generate_sales_report` for 2026, then for 2026 covering 18 months.
- **Claude**: 12 months worked (114 orders, revenue 1,180,370, waiting for approval). For 18 months Claude called the
  task tool, but its request did not list the `io.modelcontextprotocol/tasks` extension, so the server answered with
  the designed fallback ("12 months max without Tasks") and Claude showed the call as Failed. Server log (names only)
  confirmed Claude sent client capabilities, protocol version and client info in `_meta`, with no task opt-in.
- **ChatGPT**: 12 months worked. For 18 months it asked me to confirm in chat, then the server refused with the same
  fallback sentence ("this connection does not support MCP Tasks"). ChatGPT does not offer Tasks either.
- **What this means**: the fallback behaved as designed, and the Tasks handler (get, update, cancel, input_required)
  is proven only by the 26 tests, not by a live client. I report it as it happened. It may be a client gap, or a
  difference in how clients announce the extension; I did not change the server to guess.
- Client matrix: https://modelcontextprotocol.io/extensions/client-matrix

## Setup notes
- Step 14 **shares step 13's D1** (`learn-mcp-step-13-auth`): the account is at the 10-database Free limit. Both
  Workers must use the same `BETTER_AUTH_SECRET`, because it encrypts the signing keys stored in D1. Mine differed
  at first, which broke sign-in until I deleted the one stale key row so it regenerated.
- Own Neon branch `step-14` and own Hyperdrive `learn-mcp-step-14` (caching **off**: with row-level security a cached
  read could cross companies). The Hyperdrive was first pointed at step 12's host by mistake; fixed with
  `wrangler hyperdrive update --origin-host`.
- To make room I deleted Neon branch `step-11-dev` and Hyperdrive `learn-mcp-step-08-enterprise`.
- Wrangler warns the secret is short and low-entropy; replace it with `openssl rand -base64 32` on both Workers
  (then clear the `jwks` table) before any real use.

## Tests
`npm test`: 500 tests pass, including 26 new ones for tasks (cross-company get/update/cancel, cancel terminates
the run, a removed user while waiting, wrong answerer, timeout, fallback for clients without Tasks).
Python twin of the logic: `python/report_tasks.py` (`uv run pytest -q` in `python/`).

## Still to do
Defence recording is not required at step 14 (next one is step 15).
