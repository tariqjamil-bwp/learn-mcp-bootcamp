# Automated tool-choice results

- Run: 2026-12-30T23:31:48.090Z
- Model: `claude-opus-5-6`, effort medium
- Server: https://learn-mcp-step-19.tj-yazman.workers.dev/mcp, read-only token
- Result: 20 of 20 passed, 0 failed, 0 could not be judged. Cost about $0.408.

| Case | Role | Expected | Called | Screen | Result | Why |
| --- | --- | --- | --- | --- | --- | --- |
| overview-last-quarter | manager | show_dashboard or show_dashboard | show_dashboard | dashboard.html | pass | called show_dashboard |
| forecast-last-quarter | manager | show_dashboard | show_dashboard, show_dashboard | dashboard.html | pass | called show_dashboard |
| forecast-next-months | manager | show_dashboard | show_dashboard | dashboard.html | pass | called show_dashboard |
| forecast-next-month | manager | show_dashboard | show_dashboard | dashboard.html | pass | called show_dashboard |
| overview-this-year | manager | show_dashboard or show_dashboard | show_dashboard, get_sales_summary | dashboard.html | pass | called show_dashboard |
| overview-last-month | manager | show_dashboard or show_dashboard | show_dashboard, show_dashboard | dashboard.html | pass | called show_dashboard |
| dashboard-plain | manager | show_dashboard | show_dashboard | dashboard.html | pass | called show_dashboard |
| trend-twelve-months | manager | show_dashboard or get_sales_summary | show_dashboard | dashboard.html | pass | called show_dashboard |
| best-sellers-year | manager | show_dashboard or get_sales_summary | show_dashboard | dashboard.html | pass | called show_dashboard |
| best-customers-quarter | manager | show_dashboard or get_sales_summary | show_dashboard | dashboard.html | pass | called show_dashboard |
| newest-orders-dashboard | staff | show_dashboard or list_orders | show_dashboard | dashboard.html | pass | called show_dashboard |
| bar-chart-product | manager | get_sales_summary | get_sales_summary | sales-chart.html | pass | called get_sales_summary |
| stopped-ordering | manager | answer_business_question | answer_business_question | none | pass | called answer_business_question |
| return-policy | staff | search_sales_policy | search_sales_policy | none | pass | called search_sales_policy |
| enter-order | staff | new_order_form | new_order_form | order-form.html | pass | called new_order_form |
| best-city | manager | answer_business_question | answer_business_question | none | pass | called answer_business_question |
| order-value-by-month | manager | answer_business_question | answer_business_question | none | pass | called answer_business_question |
| never-sold | manager | answer_business_question | answer_business_question | none | pass | called answer_business_question |
| orders-one-customer | staff | list_orders | list_orders, list_orders, list_orders | orders-table.html | pass | called list_orders |
| no-tool-geography | staff | no tool | no tool | none | pass | no tool, as expected |
