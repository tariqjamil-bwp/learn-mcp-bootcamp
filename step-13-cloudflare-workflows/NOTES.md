# Step 13 notes: durable year-end reports with Cloudflare Workflows

Live server: https://learn-mcp-step-13.tj-yazman.workers.dev/mcp

## What I built
- `start_sales_report(year)`: saves a `reports` row in Neon, creates a Workflow run, and answers at once with a report id.
- `get_report_status(report_id?)`: the report's state (`running`, `waiting_for_approval`, `published`, `refused`, `failed`, `expired`), the stage and pages read, and once the numbers exist the totals by month, top 10 products and top 10 customers. With an id it also shows Cloudflare's own word for the run (`engine`). Without an id it lists the company's five newest reports (no numbers).
- `approve_report(report_id)`: admins only. Sends the `approval` event to the report's run.
- The Workflow class `SalesReportWorkflow` (`src/report-workflow.ts`) lives in the same Worker as `/mcp` and is bound as `REPORT_WORKFLOW`. All its logic is `runSalesReport` in `src/reports.ts`, so tests can run it with a fake step.

## The steps of a run, and why each is safe to repeat
| Step | What it does | Why a second run is harmless |
| --- | --- | --- |
| `check starter` | Reads the starter's membership and role from D1 | Only reads. The answer is saved. |
| `plan` | Counts the year's orders and notes the newest order id | Only reads, plus `SET pages_total` (an absolute number, not an add). |
| `read page N of M` | Adds up the next 500 orders in Postgres (by month, product, customer) and sets `pages_done = N` | Same page number and same "after" id give the same answer. Keyset paging (`order_id > last`) with a ceiling saved by `plan`, so new orders arriving mid-run cannot shift a page. |
| `save report` | Writes the summary and moves the report to `awaiting_approval` | `WHERE status IN ('running','awaiting_approval')`: if the first try wrote and its answer was lost, the retry writes the same numbers again. |
| `wait for approval` | `step.waitForEvent`, 7 days | Parked at Cloudflare: no CPU, no memory. An event sent early is kept. Timeout throws, and the run marks the report `expired`. |
| `publish` | Re-reads the approver AND the starter from D1, then publishes or refuses | Conditional `UPDATE ... WHERE status='awaiting_approval'`, and it returns the row's status afterwards, so a repeat gives the same answer. |

Money is added in whole cents and the merge of pages is pure, so the report is the same for any page size (tested with 1, 2, 7 and 500).

## Tenant isolation and authority at run time
- The run's params carry the step 7 tenant envelope (`orgId`, `userId`, `requestId`). The run is named `org_<orgId>_report_<uuid>` (`reportRunId` in `tenant-names.ts`). Cloudflare allows no ":" in a run name, so "_" is used and the name has exactly one reading because the report id is always a 36 character UUID.
- No tool takes a company or user id. The tools look the report up in Neon (forced row-level security) BEFORE they build the run's name, so another company's id gets the same answer as an id that does not exist, and nothing is sent to its run.
- Every Neon query goes through `forTenant`, like every tool. The database to use comes from D1 (`routingFor`), never from the params.
- **Authority at run time:** a run is not a login. The starter is checked when the run begins. Right before publishing, the approver must still be an admin and the starter still a member, both read from D1 at that moment. If not, the report becomes `refused` with a fixed reason and `published_at` stays empty. The approval event is a request, not proof: an event naming a plain member, or an admin of another company, is refused too.
- Reasons stored in the report are fixed sentences. The Workflow's error text is never shown to the model (it could quote customer data); only the engine status word is.

## Tests (474 in total, 47 new)
`test/reports.test.ts` uses a real Postgres (PGlite) and a fake Workflow step that saves results by name, retries failures and can fail after writing:
- replay after a crash runs no step twice;
- a page that fails twice is retried and not counted twice;
- steps that wrote and then lost their answer run twice and change nothing (this caught a real bug: my first `save report` only allowed `status = 'running'` and ended the run as failed on a retry);
- a step that keeps failing ends the run as an error and the row says `failed`;
- **the approver is demoted between approval and publish: the report is refused, not published**; same for a removed approver, a departed starter, a forged event, and another company's admin;
- timeout gives `expired`; too many orders gives a clear `failed`; bad params are dropped;
- `test/matrix.test.ts` also locks the new `reports` table (forced RLS, no TRUNCATE) and checks both tools with RLS skipped.

## Live test (30 Dec 2026)
- Deployed as `learn-mcp-step-13`: own D1 (`learn-mcp-step-13-auth`), Neon branch `step-13`, Hyperdrive `learn-mcp-step-13`, Workflow `learn-mcp-step-13-sales-report`, queues `order-imports-step-13` and `order-imports-step-13-dlq`.
- ChatGPT (`chatgpt.png`, `chatgpt-numbers.png`): started a 2026 report, checked it until it waited for approval, approved it as the company admin, and it showed `published`. Totals: **114 orders, 1,774 units, revenue 1,180,370**. I recomputed the same three numbers with plain SQL on the Neon branch and they match exactly.
- Claude (`claude.png`): same three prompts (add one sentence of your own about what Claude showed).
- Cloudflare's view of that run (`wrangler workflows instances describe`): `check starter` 0 s, `plan` 2 s (`total 114, pages 1`), `read page 1 of 1` 1 s, `save report` 1 s, `wait for approval` 49 s (parked), `publish` 1 s, all successful, total 54 s.
- A first report ran against a company that had no demo data yet. It correctly produced an empty report (0 orders) and is still parked at approval; it will expire by itself after 7 days.
- The authority-at-publish rule and retries are proved by `test/reports.test.ts`, not by a live test: demoting a real admin live would have locked my own test account out.

## Where to watch runs and how to test a retry
- Cloudflare dashboard: **Workers & Pages, Workflows, learn-mcp-step-13-sales-report, Instances**. Each instance lists its steps with times, outputs and any retry attempts. From a terminal: `npx wrangler workflows instances list learn-mcp-step-13-sales-report` and `npx wrangler workflows instances describe learn-mcp-step-13-sales-report <instance id>` (the instance id is `org_<company id>_report_<report id>`).
- To see a retry live, make a step fail for a short time (for example put a wrong password in the Hyperdrive config, start a report, then fix it): the failing step shows attempts waiting 5, 10, 20, 40 seconds, and the run continues from that same step once the database is back. I did not do this on the live server, because it would break the step 13 tools for everything else. `test/reports.test.ts` does the same with a fake step.

## Free plan facts that shaped the design
- 10 ms CPU per step, so Postgres adds the numbers up (one SQL per page) and the Worker only merges a handful of small rows. Pages of 500 orders; at most 50,000 orders per report (100 page steps, far below the 1,024 steps a Free run may have).
- Up to 100 runs at once, finished runs kept for 3 days, `waitForEvent` timeout allowed up to 365 days (I use 7 days).
- A step result must stay under 1 MiB: each page returns only the grouped totals.

## Decisions and limits worth knowing
- **Queues:** step 12's queues have one consumer each, so deploying step 13 with the same names would have taken them over. Step 13 has its own (`order-imports-step-13` and `-dlq`).
- **Hyperdrive:** the account is limited to 10. I deleted `learn-mcp-step-07-enterprise` (my choice on a card, then I ran the command myself) to make room for `learn-mcp-step-13`. `HYPERDRIVE_ENTERPRISE` still points at step 10's config as in steps 11 and 12; no company in this D1 uses the dedicated tier, so nothing can route to it. Step 14 needs another free slot (or reuse of this one).
- **Workflow name:** unique per Cloudflare account. Step 14 must rename it (`learn-mcp-step-14-...`) or deploying would take this one over.
- Neon is now at 10 of 10 branches (the new `step-13` branch took the last one).
- Python study twin: `python/sales_report.py` (git-ignored, not deployed): a `Journal` that saves steps by name, the same report logic on sqlite, and 6 pytest tests.
