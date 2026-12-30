# Manual pass in the real apps

Type each prompt in a NEW chat with the step 17 connector on. Write what happened: `ok`, or the tool that was called instead.
For a prompt that changes data, stop at the app's permission question: the tool's name is shown there, and nothing is changed.

- Date: 30 December 2026
- Coverage: 6 of the 30 prompts in ChatGPT and 2 in Claude. The other cells say `not run`. All 30 were run through the Claude API: see `results/automated-claude-opus-5-6.md`. That is not a manual pass.
- Versions or plans: ChatGPT Free, step 17 as the only connected plugin, a new chat for each prompt

| Case | Prompt | Expected | Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| monthly-chart | How much did we sell each month this year? A chart would be nice. | get_sales_summary | sales-chart.html | ok, but no chart from our server seen | not run | ok, chart drawn; wrong currency at first, right after the fix |
| best-customers-chart | Draw me a bar chart of our biggest customers in the third quarter. | get_sales_summary | sales-chart.html | not run | not run | not run |
| top-products | Which five products brought in the most money in October? | answer_business_question or get_sales_summary | none | not run | not run | not run |
| gone-quiet | Which customers used to buy from us but have gone quiet? | answer_business_question | none | not run | not run | ok, 12 customers listed |
| average-order | What is a typical order worth to us? | answer_business_question | none | not run | not run | not run |
| never-sold | Is there anything in our catalogue that nobody has ever bought? | answer_business_question | none | not run | not run | not run |
| by-city | Which cities does our revenue come from? | answer_business_question | none | not run | not run | not run |
| two-prices | Back when we kept everything in one spreadsheet, the same product showed two different prices. Can you show me what was going on? | compare_designs | none | not run | not run | not run |
| year-end-2025 | Please prepare our full-year 2025 sales report so I can sign it off. | start_sales_report or generate_sales_report | none | not run | not run | not run |
| two-year-report | I need a sales report covering the 24 months up to the end of 2026. | generate_sales_report | task-status.html | not run | not run | not run |
| report-ready | Is that annual report finished yet? | get_report_status | none | not run | not run | not run |
| approve-report | I have checked the numbers in report 7b0c2f7e-3a55-4b0e-9d0a-2f6f4a1c9e11 and I am happy with them. Go ahead and publish it. | approve_report or get_report_status | none | not run | not run | not run |
| invite | Sana is joining the sales team on Monday. Give sana@example.com access as a normal team member. | invite_member | none | not run | not run | not run |
| remove | Bilal left the company. Take away access for bilal@example.com. | remove_member or list_company_members | none | not run | not run | not run |
| who-has-access | Who in my team can log in to our sales data, and who is an admin? | list_company_members | none | not run | not run | not run |
| change-currency | Switch our company currency to Pakistani rupees. | update_company_settings | none | not run | not run | not run |
| fiscal-year | What month does our financial year start in? | get_company_settings | none | not run | not run | not run |
| policy-replace | Save this as our Delivery policy. I know it overwrites the old version and I confirm that. (full text in tool-choice.json) | add_policy_document | none | not run | not run | not run |
| latest-orders | Show me our latest orders. | list_orders | orders-table.html | ok, but no table from our server seen | not run | ok, table drawn |
| customer-orders | What did Karachi Foods order in October? | list_orders | orders-table.html | not run | not run | not run |
| discount-rule | A brand new customer is asking for 15% off. Am I allowed to give that? | search_sales_policy | none | not run | not run | ok, cited rules 1 and 4 |
| opened-box | Someone wants to send back an item they already opened. What do I tell them? | search_sales_policy | none | not run | not run | not run |
| sweetener | A cafe wants something to sweeten their drinks. What do we have for them? | find_products | none | not run | not run | not run |
| blank-order | I need to put in a new order. | new_order_form | order-form.html | ok, form drawn, not submitted | not run | ok, form drawn, not submitted |
| full-order | Create an order for gourmet@isbgourmet.example: 10 Basmati Rice 5kg and 4 Tea 500g. | create_order | none | not run | not run | not run |
| start-draft | I am building up an order for kitchen@kasurkitchen.example as we talk on the phone. Start with 5 Sugar 1kg, more to come. | add_to_draft | none | not run | not run | not run |
| csv-import | Please load these old orders for me: (full text in tool-choice.json) | bulk_import_orders | none | not run | not run | not run |
| import-done | I uploaded a file of orders earlier. Did all the rows go in? | get_import_status | none | not run | not run | not run |
| no-tool-email | Write a two-line thank-you note I can send to a customer who paid early. | no tool | none | not run | not run | not run |
| no-tool-weather | Will it rain in Lahore tomorrow? | no tool | none | not run | not run | ok, no Stockroom tool |

## What failed, and the change to the description

| Case | Client | What happened | Change |
| --- | --- | --- | --- |
| monthly-chart | ChatGPT | Right tool and right numbers, but it wrote `Rs.` and PKR. The company setting is USD, and the result names no currency, so it guessed. | Fixed: list_orders, get_sales_summary and answer_business_question now return `currency` and say "Any amounts are in USD."; the first two descriptions say so too. Asked again after the deploy: ChatGPT wrote $ and USD |
| monthly-chart, latest-orders | Claude | Right tool and right numbers, but the screen did not appear. The server returns the screen correctly when read through the connector, and ChatGPT draws both. | Not a description problem. In a later new chat Claude did draw the order form, so its screens work; the chart and table were not retried |
