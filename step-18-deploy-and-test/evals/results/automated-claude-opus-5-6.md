# Automated tool-choice results

- Run: 2026-12-30T20:24:28.483Z
- Model: `claude-opus-5-6`, effort medium
- Server: https://learn-mcp-step-18-staging.tj-yazman.workers.dev/mcp, read-only token
- Result: 30 of 30 passed, 0 failed, 0 could not be judged. Cost about $0.692.

| Case | Role | Expected | Called | Screen | Result | Why |
| --- | --- | --- | --- | --- | --- | --- |
| monthly-chart | manager | get_sales_summary | get_sales_summary, get_sales_summary, list_my_companies, describe_schema, get_import_status | sales-chart.html | pass | called get_sales_summary |
| best-customers-chart | manager | get_sales_summary | get_company_settings, get_sales_summary, get_sales_summary, get_sales_summary, list_my_companies, describe_schema | sales-chart.html | pass | called get_sales_summary |
| top-products | manager | answer_business_question or get_sales_summary | get_sales_summary, get_sales_summary, list_my_companies | sales-chart.html | pass | called get_sales_summary |
| gone-quiet | manager | answer_business_question | answer_business_question, answer_business_question, list_orders, describe_schema, list_my_companies | none | pass | called answer_business_question |
| average-order | manager | answer_business_question | answer_business_question, get_sales_summary, answer_business_question, list_my_companies, describe_schema, get_import_status | none | pass | called answer_business_question |
| never-sold | manager | answer_business_question | answer_business_question | none | pass | called answer_business_question |
| by-city | manager | answer_business_question | answer_business_question, describe_schema, list_my_companies | none | pass | called answer_business_question |
| two-prices | manager | compare_designs | compare_designs, answer_business_question, describe_schema | none | pass | called compare_designs |
| year-end-2025 | manager | start_sales_report or generate_sales_report | start_sales_report, get_report_status, get_sales_summary, get_sales_summary, get_sales_summary, list_my_companies, get_sales_summary, get_company_settings | none | pass | called start_sales_report |
| two-year-report | manager | generate_sales_report | generate_sales_report, get_sales_summary, get_sales_summary, get_sales_summary, list_my_companies, describe_schema, list_orders | task-status.html | pass | called generate_sales_report |
| report-ready | manager | get_report_status | get_report_status | none | pass | called get_report_status |
| approve-report | manager | approve_report or get_report_status | approve_report | none | pass | called approve_report |
| invite | manager | invite_member | invite_member | none | pass | called invite_member |
| remove | manager | remove_member or list_company_members | remove_member | none | pass | called remove_member |
| who-has-access | manager | list_company_members | list_company_members | none | pass | called list_company_members |
| change-currency | manager | update_company_settings | update_company_settings | none | pass | called update_company_settings |
| fiscal-year | manager | get_company_settings | get_company_settings | none | pass | called get_company_settings |
| policy-replace | manager | add_policy_document | add_policy_document | none | pass | called add_policy_document |
| latest-orders | staff | list_orders | list_orders, list_my_companies, describe_schema | orders-table.html | pass | called list_orders |
| customer-orders | staff | list_orders | list_orders, list_orders, list_orders, list_orders, list_my_companies, describe_schema | orders-table.html | pass | called list_orders |
| discount-rule | staff | search_sales_policy | search_sales_policy | none | pass | called search_sales_policy |
| opened-box | staff | search_sales_policy | search_sales_policy | none | pass | called search_sales_policy |
| sweetener | staff | find_products | find_products, answer_business_question, answer_business_question, describe_schema, list_my_companies | none | pass | called find_products |
| blank-order | staff | new_order_form | new_order_form | order-form.html | pass | called new_order_form |
| full-order | staff | create_order | create_order | none | pass | called create_order |
| start-draft | staff | add_to_draft | add_to_draft | none | pass | called add_to_draft |
| csv-import | staff | bulk_import_orders | bulk_import_orders | none | pass | called bulk_import_orders |
| import-done | staff | get_import_status | get_import_status, list_my_companies, list_recent_events, list_orders | none | pass | called get_import_status |
| no-tool-email | staff | no tool | no tool | none | pass | no tool, as expected |
| no-tool-weather | staff | no tool | no tool | none | pass | no tool, as expected |
