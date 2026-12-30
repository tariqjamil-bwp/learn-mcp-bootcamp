# Automated tool-choice results

- Run: 2026-12-30T16:34:01.316Z
- Model: `claude-opus-5-6`, effort medium
- Server: https://learn-mcp-step-17.tj-yazman.workers.dev/mcp, read-only token
- Result: 2 of 2 passed, 0 failed, 0 could not be judged. Cost about $0.107.

| Case | Role | Expected | Called | Screen | Result | Why |
| --- | --- | --- | --- | --- | --- | --- |
| latest-orders | staff | list_orders | list_orders | orders-table.html | pass | called list_orders |
| full-order | staff | create_order | create_order | none | pass | called create_order |
