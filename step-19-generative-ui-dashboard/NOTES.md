https://learn-mcp-step-19.tj-yazman.workers.dev/mcp

# Step 19 notes: an intent-driven sales dashboard

Deployed 31 Dec 2026 (Worker `learn-mcp-step-19`). The live URL above is tested in Claude and ChatGPT.

## What I built on top of step 18

- **`show_dashboard`**: one read-only tool. The model picks a `view` (overview, trend, forecast, top_products, top_customers, recent_orders) and a `period` (this_month, last_month, this_quarter, last_quarter, year_to_date, last_12_months, all). The server returns panels; the screen draws them.
- **A widget library** (`widgets/shared/`): KPI card, bars, line (with a dashed forecast), table, notice, one host hook, one theme. The new `dashboard` screen and the rebuilt `sales-chart` screen are made only from it.
- **Server-side periods and forecast** (`src/dashboard-core.ts`, pure and tested): "last quarter" is worked out by the server, the % change compares with the quarter before, the forecast is a straight line and says it is an estimate.
- **The `monthly-sales-review` skill (v1.1.0)** now starts from the dashboard views, and says a forecast is an estimate.
- **20 evaluation prompts** (`evals/dashboard-intents.json`) with the expected tool, arguments and screen for each.
- **Python twin** of the pure part: `python/dashboard_core.py`.

Design, ten intents mapped to tools and screens, and the reasons: [DASHBOARD.md](DASHBOARD.md).

## Tenant isolation (the top risk)

- `show_dashboard` takes no company or user id (a test sends `org_id` and checks it is ignored).
- It calls the same tenant-scoped functions as `get_sales_summary` and `list_orders`: fixed SQL, `$1` is the company from the verified token, inside `forTenant` (row-level security).
- `test/matrix.test.ts` runs all six views, with and without a period, against a real Postgres as two companies, with RLS on and with it skipped, and checks the KPI cards equal the company's exact own totals.
- The screen is the same HTML for every company (tested), loads nothing from outside, never uses `window.openai`, and no widget source may contain `innerHTML`, `dangerouslySetInnerHTML` or `eval(` (tested).
- Scope: `show_dashboard` needs `sales:read`; it is in the audit/untrusted-data lists in `src/guard.ts`.

## Tests

`npm test`: all 34 test files pass on my machine (step 18 had 31). `npm run typecheck` is clean. Python twin of the dashboard maths: `python/dashboard_core.py` with `python/test_dashboard_core.py` (not run on my machine yet).

## Evaluation (20 prompts, `npm run evals:dashboard`)

| Where | Result |
|-------|--------|
| Automated, Claude API with the live server | 20 of 20 passed (model `claude-opus-5-6`, about $0.41): `show_dashboard` for the dashboard questions, and `get_sales_summary`, `answer_business_question`, `search_sales_policy`, `new_order_form` and `list_orders` for the others. Run: `npm run evals:dashboard`. Details: `evals/results/dashboard-intents-claude-opus-5-6.md`. |
| Claude (claude.ai) | Passed. "How did we do last quarter?" gave the overview (`claude.png`: KPI cards, line, top products). "Show me a forecast for the next 3 months" gave the forecast with a dashed estimate line (`claude-forecast.png`). |
| ChatGPT | Passed. "how was last quarter sales" gave the same overview (`chatgpt.png`); "prediction for next 3 months" gave the same forecast (`chatgpt-forecast.png`). Same numbers as Claude. |

Both clients picked `show_dashboard` and the right view from a loosely worded question (ChatGPT even with a typo).

## Resources: what is shared with step 18, and why

Step 19 changes no tables and writes no new kind of data, and the Cloudflare Free plan has no room for another Hyperdrive or D1. So it **shares step 18's sign-in D1 (step 13's), settings KV and Hyperdrive/Neon branch**, and has its **own** Worker, queues, Workflow and Durable Object. This is a deliberate exception to "each step gets its own Neon branch": nothing in step 19 can break step 18's data. If you want the clean split later: create a Neon branch `step-19` from `step-18`, a Hyperdrive on it, and put its id in `wrangler.jsonc`.
Step 18's staging environment is not repeated (one environment, `production`).

## Reflection: where generative UI helps, and where a fixed UI is better

**It worked well when** the question was broad and the answer was a picture ("how did we do last quarter?"): the user did not need to know that a dashboard, a period or a view exists. Letting the server own dates, percentages and the forecast removed the model's weakest skills (date maths) from the loop. A small set of approved panels kept it safe: the model can choose and fill, but cannot write page code.

**A fixed UI would have been better when**
- the same screen is read every morning: a person wants the same layout in the same place, not whatever the model chose today;
- exact, exportable numbers matter (a CSV, a printed report, an audit): a screen is a poor substitute for a download;
- the question is ambiguous ("show me sales"): the model has to guess a view, and a wrong guess wastes a turn. A fixed menu would show all choices;
- trust is at stake: a forecast drawn as a confident line is believed more than it should be. The dashed line and the ESTIMATE note help, but a fixed report with its method written on it is safer;
- latency counts: choosing the tool, then fetching, then rendering costs more than opening a page.

**What I would do next:** let the user pin a view so it opens the same way each time (a fixed screen inside the generative one), and add a "download CSV" tool for the numbers.

## Not done / honest limits

- Neither Claude nor ChatGPT shows MCP *Tasks* or *Events* yet (see steps 14 and 15); step 19 does not depend on them.
- The forecast is a straight line through up to 12 months. It knows nothing of seasons, prices or new customers.
- The numbers in "change vs the period before" compare with the calendar period before, not the same period last year.
- The demo data is the shared demo company copied into my company, so December 2026 has no orders yet and the forecast starts there.
- The eval's read-only token cannot call write tools, so write prompts only check that the right tool is chosen.
- No defence recording is required at step 19 (the milestones are 04, 08, 10, 15, 18, 21).
