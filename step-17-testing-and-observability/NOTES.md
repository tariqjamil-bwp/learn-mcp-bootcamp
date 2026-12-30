https://learn-mcp-step-17.tj-yazman.workers.dev/mcp

# Step 17: Testing, evals and observability

Worker `learn-mcp-step-17`, built on step 16. The test plan is in [TESTING.md](TESTING.md), the evals in [evals/README.md](evals/README.md), and where to look when something breaks in [OBSERVABILITY.md](OBSERVABILITY.md).

## What I added

- **Integration tests over MCP** (`tests/integration/`): two test users sign up, press Allow, get a token and call `/mcp`, as Claude does. They prove that one user never sees the other's orders, draft, members or settings, and that a removed member's token stops working at once.
- **Evals** (`evals/`): 30 prompts from a sales manager and staff, each with the expected tool, arguments and screen. `npm run evals` sends them to the Claude API with the live server attached and writes a results table. Its token can only read, so an eval cannot change any data.
- **Structured logs**: one JSON line per tool call, queue message and report run (tool, user id, company id, duration, result, error type). Argument names are logged, never their values.
- **Traces**: our own spans for each tool, database transaction, statement, queue and workflow.
- **CI**: `.github/workflows/step-17.yml` runs the type check, the cross-tenant tests, all tests and the search check on every push. There is no path filter, so no push skips it.

## Results

| Check | Result |
| --- | --- |
| `npm test` | 601 tests pass in 30 files |
| CI on GitHub | [first run](https://github.com/tariqjamil-bwp/learn-mcp-bootcamp/actions/runs/52804463598): every check passed in 2 min 13 s |
| `npm run evals` | 30 of 30, `claude-opus-5-6`, one run, about $0.63. Table: [automated-claude-opus-5-6.md](evals/results/automated-claude-opus-5-6.md) |
| Manual pass, ChatGPT | 6 prompts: right tool each time; chart, table and form drawn |
| Manual pass, Claude | 3 prompts: right tool each time; the form drew, the chart and table did not appear on the first try |

The manual pass covers 6 of the 30 prompts. The rest are marked `not run` in [manual-results.md](evals/manual-results.md).

## What the evals and the manual pass found

1. **A misleading answer.** A discount question passed (right tool), but the answer said the policies "do not cover it". The truth was that no policies were loaded. The tool now says exactly that, and I loaded them.
2. **A guessed currency.** ChatGPT wrote rupees for a company set to USD, because our results named no currency. Orders, totals and answers now carry `currency`. Asked again after the deploy, ChatGPT wrote USD. The 30 evals ran before this change.
3. **A test that could fail by chance.** A tenant test looked for the other company's order id, `144`, as plain text, and once found it inside a random order number. No data had leaked. It now compares whole ids.
4. **Not fixed yet.** `start_sales_report` and `generate_sales_report` overlap. Product search is weak on indirect wording: "something to sweeten drinks" ranks Sugar 5th.

The lesson: a right tool choice is not yet a right answer. Finding 1 passed the eval and was still wrong.

## Reading a trace

`list_orders` took 2.32 s in total: about 0.75 s for three sign-in lookups in D1, one after another, 1.21 s for the database transaction, about 0.14 s for the rate limit. Only 81 ms was CPU, so the time is waiting, not computing. See `trace.png`.

## Screenshots

`claude.png` and `chatgpt.png` each combine four separate screenshots: the CI run, the eval results, the app itself, and a trace of a tool call from that app. `log-line.png` shows one structured log line.

## Known limits

- The Metrics tab in Cloudflare showed "No data" each time I looked, although the Observability tab of the same Worker had the requests, logs and traces. I have no explanation yet.
- Sign-in requests show red traces (`SQLITE_AUTH`). They answer 200; the reason is in OBSERVABILITY.md.
- One eval run is one sample. A model can answer differently next time.
- Neon is replaced by a fake or by PGlite in the tests. Hyperdrive, Workers AI and real queues are only checked live.

## Resources

New: Neon branch `step-17`, Hyperdrive `learn-mcp-step-17`, queues `order-imports-step-17` and `order-events-step-17` (each with `-dlq`). Reused: D1 `learn-mcp-step-13-auth` (with one added read-only client for the evals) and step 13's sign-in secret. I deleted the step 08 Hyperdrive to make room, so the step 08 Worker can no longer reach its database.
