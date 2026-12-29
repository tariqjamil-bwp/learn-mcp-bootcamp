# Step 12 notes: background order imports with Queues

Live server: https://learn-mcp-step-12.tj-yazman.workers.dev/mcp

## What I built
- `bulk_import_orders(csv)`: checks the header and size, saves an `imports` row in Neon, splits the rows into messages of 50, puts them on the `order-imports` queue and answers at once with an import id.
- The Worker's `queue()` handler (same Worker as `/mcp`) is the consumer. `get_import_status(import_id?)` reads what it recorded.
- CSV format: `customer_email,product,quantity,order_date`. One row is one order with one product. Row numbers start at 1 (the line under the header).
- Limits: 2000 rows and 200,000 characters per call (the CSV travels through the model's context).

## Queue settings and why
| Setting | Value | Why |
| --- | --- | --- |
| `max_batch_size` | 5 messages | Up to 250 rows per consumer run: fewer runs, still small enough to finish quickly. |
| `max_batch_timeout` | 5 s | Do not wait long for a full batch; the user is waiting. |
| `max_retries` | 4 | Transient trouble (Neon asleep) passes in a few tries; after that a human should look. |
| `dead_letter_queue` | `order-imports-dlq` | Messages that keep failing are set aside, not lost and not looping. |
| `max_concurrency` | 2 | A big import cannot flood Neon with connections. |
| retry delay | 5, 10, 20 ... 60 s | Gives a sleeping database time to wake. |

## Tenant isolation and authority
- Every message carries the step 7 tenant envelope (`orgId`, `userId`, `requestId`).
- A queue message is not a login. Before **every** batch the consumer re-reads the person's membership and role from D1 (`resolveTenant`). Not a member, or a role not in `IMPORT_ROLES`: the import is marked `refused` with a reason and nothing is written. Once refused it stays refused, even if the person is added back.
- The import must exist for that company AND that person (`org_id` and `started_by`), otherwise the message is dropped. Orders are written through `forTenant`, so row-level security applies exactly as for `create_order`. `imports` and `import_rows` have forced RLS like every business table.
- `get_import_status` shows only imports the signed-in person started.
- Failure reasons are fixed sentences we wrote. They never quote the CSV, because the model reads them back and a cell could contain instructions.

## Idempotency (a retried message never makes a second order)
- `import_rows` has the primary key `(org_id, import_id, row_no)`. A row is recorded in the **same transaction** as its order, so both commit or neither does.
- The consumer skips rows already recorded. If two deliveries race, the second insert hits the primary key, rolls back, and is retried, then skips.

## Which errors retry
- **Retry** (throw): Neon or D1 unreachable, a database error. Backed off, then dead-letter queue after 4 tries. The dead-letter handler marks that message's rows `failed` ("could not be saved after several tries").
- **Do not retry** (record or drop): a bad row (marked failed with a reason), an unknown customer or product (failed), a message with the wrong shape or an unknown import (dropped), a person who lost access (import refused). A retry cannot fix any of these.

## Queue or Workflow?
Queue: many independent small pieces (one row's order does not depend on another). Workflow (step 13): one job with ordered steps, waits and a status to check.

## Looking ahead: file uploads
Today the CSV is pasted into the tool call, so it passes through the model and must stay small. With MCP's File Uploads extension (experimental draft), `bulk_import_orders` would instead return an upload target: a pre-signed URL for Cloudflare R2 under a key like `org:<orgId>:imports/<importId>.csv`. The client sends the file straight there, the tool then takes only the key, and the producer reads the file from R2 and queues the rows. The key prefix keeps companies apart, and the 2000-row limit could grow because the bytes no longer pass through the model.

## Test CSV
`sample-orders.csv` has 6 good rows and 5 deliberately bad ones (unknown customer, unknown product, quantity 0, bad email, future date). Expected: 6 saved, 5 failed.

## Results (live test, 30 Dec 2026)
- Deployed as `learn-mcp-step-12` with its own D1 (`learn-mcp-step-12-auth`), Neon branch `step-12`, Hyperdrive `learn-mcp-step-12` and queues `order-imports` and `order-imports-dlq`.
- Claude (`claude.png`): `sample-orders.csv` imported as import `45ef3af7-fdb8-4aa9-b7b4-af60324963a9`. The tool answered at once, status was polled until finished: **6 saved, 5 failed**. The failed rows were 7 (no such customer), 8 (product not in catalogue), 9 (quantity), 10 (bad email) and 11 (future date), each with a fixed reason.
- ChatGPT (`chatgpt.png`): the same CSV as import `07634afe-ace0-4737-be90-c2835262819e`: **6 saved, 5 failed**, same reasons. Two imports of the same CSV made 12 orders, because every import call adds new orders (the tool description says not to repeat a call).
- Observed: the model may repeat a customer email from the CSV it already has in its context. The reasons stored by the server never quote the CSV.
- Authority at run time (a user removed mid-import has the rest refused) and idempotency (a message delivered twice) are proved by `test/imports.test.ts`, not by a live test.

## Cost and limits learned
- Neon is at 9 of 10 branches, and the Cloudflare account was at 10 of 10 Hyperdrive configs. Step 12 needed one, so `learn-mcp-step-09-enterprise` (a Hyperdrive nothing in step 12 uses) was deleted. Step 12 reuses step 10's enterprise Hyperdrive for its unused `HYPERDRIVE_ENTERPRISE` binding.
