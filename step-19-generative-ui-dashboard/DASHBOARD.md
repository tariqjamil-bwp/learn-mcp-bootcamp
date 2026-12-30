# Step 19: the dashboard design

Idea: the user asks in plain words. The model picks a tool; the tool's result comes with a screen (widget). No menus.

## Fixed, approved parts, open

Book lesson 20.10 names three kinds of screen. We use **approved parts**: a small library of screens we wrote and checked.
The model chooses and fills them. It never writes HTML. That keeps untrusted text safe and every figure tenant-scoped.

## What exists (step 18)

| Screen (widget) | Tool that opens it |
| --- | --- |
| orders-table | list_orders |
| sales-chart | get_sales_summary |
| order-form | new_order_form |
| task-status | generate_sales_report |

## What is missing

The questions a manager really asks: "how did we do last quarter?" (a KPI row with change vs the quarter before),
"what will next month look like?" (forecast), "who are my best customers?". Today these need two or three tool calls or give plain text.

## Plan

1. **New tool `show_dashboard(view, period)`**, read-only, no company or user id in its input.
   `view` is one of: overview, trend, forecast, top_products, top_customers, recent_orders.
   `period` is a word (this_month, last_month, this_quarter, last_quarter, this_year, last_year) or a from/to date pair.
   The server turns the word into dates (the model does not do date maths).
2. **New screen `dashboard`** built from shared parts: KPI card, table, chart. The old chart screen is rebuilt on the same parts.
3. Skill `monthly-sales-review` updated to say which view to call for each step.
4. 20 prompts in an eval file, each with the expected tool and view.

## Ten intents

| # | User says | Tool | Screen |
| --- | --- | --- | --- |
| 1 | How did we do last quarter? | show_dashboard overview, last_quarter | dashboard: KPI cards with % change |
| 2 | Show sales by month this year | show_dashboard trend | dashboard: line/bar chart |
| 3 | Forecast next quarter | show_dashboard forecast | dashboard: chart, forecast shown dashed |
| 4 | Top 5 products in October | show_dashboard top_products | dashboard: ranked bars |
| 5 | Who are my best customers? | show_dashboard top_customers | dashboard: table |
| 6 | Latest orders from Karachi Foods | list_orders | orders-table |
| 7 | Record a new order | new_order_form | order-form |
| 8 | Start the year-end report | generate_sales_report | task-status |
| 9 | Which customers stopped ordering? | answer_business_question | text only (no screen needed) |
| 10 | What happened lately? | list_recent_events | text (fixed list) |

## Safety (tenant isolation)

- Company and role come only from the verified token. The tool takes no company id.
- Every number comes from the same row-level-security queries as the other tools.
- Text from the database (customer and product names) is shown as plain text in the screen, never as HTML.
- The tool is read-only, so it cannot spend money or change data.

## Where a fixed screen would be better

Writing data (the order form) and anything with money: a fixed form is clearer and safer than a screen the model arranges.
