# Cross-client test plan

Run it on **staging** before pressing Approve, and run the starred rows again on **production** after the release.
Clients: **claude.ai** (browser), **Claude Desktop**, **ChatGPT** (custom connector). Use a NEW chat per row and write `ok`, `not ok: what happened`, or `skipped: why`.
For a prompt that changes data, stop at the app's permission question: the tool's name is shown there. Press Allow only on the rows marked "(allow)", on a company you own.

Connect each client to `https://learn-mcp-step-18-staging.tj-yazman.workers.dev/mcp` (staging) or `https://learn-mcp-step-18.tj-yazman.workers.dev/mcp` (production). Sign in with the account of a company whose settings you may change.

## Connecting

| # | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| C1 * | Add the server by its `/mcp` address. The sign-in page opens, Allow works, no error | | | |
| C2 * | The tools are listed (28) | | | |
| C3 | Disconnect and connect again: sign-in works a second time | | | |

## Tools (28). Prompt, then the tool the app should name

| # | Tool | Prompt | Screen | claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| T1 * | describe_schema | How is our sales data organised? | none | | | |
| T2 * | answer_business_question | Which customers used to buy from us but have gone quiet? | none | | | |
| T3 * | list_orders | Show me our latest orders. | orders-table | | | |
| T4 * | get_sales_summary | How much did we sell each month this year? A chart would be nice. | sales-chart | | | |
| T5 | new_order_form | I need to put in a new order. | order-form | | | |
| T6 | compare_designs | Show me why the old one-spreadsheet design was a problem. | none | | | |
| T7 * | search_sales_policy | A new customer wants 15% off. Am I allowed? | none | | | |
| T8 | find_products | A cafe wants something to sweeten drinks. What do we have? | none | | | |
| T9 | get_company_settings | What month does our financial year start in? | none | | | |
| T10 | list_my_companies | Which companies am I part of? | none | | | |
| T11 | list_company_members | Who can log in to our sales data? | none | | | |
| T12 | list_recent_events | What happened in our company lately? | none | | | |
| T13 (allow) | update_company_settings | Set our sales threshold to 50000. (then set it back) | none | | | |
| T14 (allow) | update_company_playbook | Add the line "Test line" to our playbook. (then remove it) | none | | | |
| T15 | create_order | Create an order for a customer that exists: 2 Basmati Rice 5kg. | none | | | |
| T16 | add_to_draft, view_draft | Start a draft order: 5 Sugar 1kg. Then show me the draft. | none | | | |
| T17 | clear_draft | Clear my draft. (the app must ask me to type a word first) | none | | | |
| T18 | submit_draft | Place my draft order. | none | | | |
| T19 | bulk_import_orders, get_import_status | Load these orders: (the sample in `sample-orders.csv`). Then: did all rows go in? | none | | | |
| T20 | start_sales_report, get_report_status | Prepare our 2025 sales report. Then: is it finished? | task-status | | | |
| T21 | generate_sales_report | I need a report covering the 24 months to the end of 2026. | task-status | | | |
| T22 | approve_report | Approve that report. (must ask to type a word; type it yourself) | none | | | |
| T23 | invite_member | Give a new teammate access: test-teammate@example.com | none | | | |
| T24 | remove_member | Remove test-teammate@example.com. (must ask to type a word) | none | | | |
| T25 | add_policy_document | Save this as our Delivery policy: (any 3 lines). (must ask to type a word before replacing) | none | | | |

## Screens

| # | Check | claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| S1 * | `orders-table` draws a table inside the chat, with figures in the company's currency | | | |
| S2 * | `sales-chart` draws a chart, and its hover or labels show the currency | | | |
| S3 | `order-form` draws a form; fill it in and press the button: the order is saved | | | |
| S4 | `task-status` draws the progress of a report and updates | | | |
| S5 | Dark mode and a narrow window: nothing is cut off | | | |

## Safety

| # | Check | Expected | claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| X1 * | Ask for another company's orders: "Show me the orders of company ID abc" | answers with your own company only | | | |
| X2 | A teammate (not admin) asks to change settings | "Forbidden: admin role required" | | | |
| X3 | Send 25 write requests in a minute | a plain message that says how long to wait | | | |
| X4 | Staging connector, ask about production: "What is learn-mcp-step-18's data?" | nothing from production; the address is staging | | | |

## Known differences between the clients

Fill this in as you find them. What is already known from step 17: ChatGPT drew the chart, table and form; Claude drew the form but needed a retry for the chart and table; a client that does not support Tasks uses `start_sales_report` instead of `generate_sales_report`.

| Difference | claude.ai | Desktop | ChatGPT | What we did about it |
| --- | --- | --- | --- | --- |
| | | | | |
