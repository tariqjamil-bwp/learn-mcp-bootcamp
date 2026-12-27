https://learn-mcp-step-09.tj-yazman.workers.dev/mcp

# Step 09 notes: generative UI with MCP Apps

> Checked live on 2026-12-27 in Claude (web) and ChatGPT for the orders table, the sales chart and a text-only answer. The order form was reported working in both. "Load more" and dark theme are not yet checked (see honest gaps).

Defence recording (not a milestone step): none required.

## What was built
- **Three screens (MCP Apps), React, built with Vite into one HTML file each** (`widgets/`): `orders-table` (for `list_orders`), `sales-chart` (for `get_sales_summary`) and `order-form` (opened by the new tool `new_order_form`, whose button calls `create_order`).
- **How a tool gets a screen.** The tool is registered with `registerAppTool` and carries `_meta.ui.resourceUri`; the screen is a separate `ui://stockroom/...` resource registered with `registerAppResource` (`src/widgets.ts`) and served with the MCP Apps media type `text/html;profile=mcp-app`. The tool still returns plain text plus `structuredContent`, so a client that can't draw screens shows the same data as text.
- **Build.** `npm run build:widgets` (`scripts/build-widgets.mjs`) builds each widget with everything inlined (the iframe blocks outside scripts) and writes `src/widgets.generated.ts` (git-ignored, rebuilt before `typecheck`, `test` and `deploy`). A Worker has no file system at runtime, so the HTML is compiled in as strings.
- **Size.** Each widget is about 450 KB (React and the ext-apps code are inlined). Worker upload 5.3 MB, 1.09 MB gzip, under the Free plan's 3 MB compressed limit.
- **Portability.** Standard `@modelcontextprotocol/ext-apps` APIs only (`useApp`, `callServerTool`); no `window.openai`. Theme comes from the host's CSS variables. No `csp` is declared, so the iframe may load nothing from outside.

## Tenant isolation decisions
- **The screens hold no data.** The same HTML goes to every company (tested for two companies). Rows arrive only in tool results, built from the verified token as before.
- **No widget sends a company or user id.** The form sends only the customer email, products, quantities and date. `create_order` takes the company from the token and checks the customer and products against that company.
- **Every widget action goes back through the server.** "Load more" calls `list_orders` and the form calls `create_order` through the host, so the same role and company checks run again on each call.
- **Duplicate orders.** `create_order` is not idempotent, so the form locks its button while the call runs and shows a receipt after success.
- **No HTML injection.** Rows are rendered as React text, never as HTML.
- `new_order_form` reads and writes nothing; it only opens the form.

## Tests
- `npm run typecheck` clean; `npm test`: 333 tests in 17 files pass (`test/widgets.test.ts` is new; the matrix test now also lists `new_order_form`).
- Step 09 CI: `.github/workflows/step-09.yml`.

## Client checks (live Worker, demo company with 125 orders)
| Check | Claude | ChatGPT |
| --- | --- | --- |
| "Show me my latest 10 orders" draws the table | yes (`claude.png`, `claude-orders.png`) | yes (`chatgpt.png`); "Load more" button visible |
| "Chart our revenue by month" draws bars | yes (`claude-chart.png`: 12 months, totals 1,263,110 / 125 orders / 1,910 units) | not captured |
| "Which customers stopped ordering?" gives text, no widget | not captured | yes (`chatgpt2.png`: 5 customers listed as text) |
| Order form (reported by Tariq: works) | yes | yes |
| "Load more" click, dark theme | not checked | not checked |

First attempt showed empty results: a new sign-in on a new step's D1 creates a new empty company, so the demo data had to be seeded for that company id (`npm run seed:live -- <company id>`).

## Honest gaps
- Clicking "Load more" and light vs dark theme are not yet checked in either client. The order form was reported working in both clients but has no screenshot. The ChatGPT chart is not captured.
- Screens were not tested in other hosts.
- Settings cache (`SETTINGS_KV`) is still the step 08 namespace; keys are prefixed by company.
- Python study twin lives in `python/` (git-ignored, not submitted).
