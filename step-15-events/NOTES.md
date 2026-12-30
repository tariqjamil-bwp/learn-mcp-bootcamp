https://learn-mcp-step-15.tj-yazman.workers.dev/mcp

# Step 15 — Events

Stockroom's sales assistant now announces two events: `order.created` and `sales.threshold_reached`.

## What I built
- **Outbox.** `createOrderWith` saves the order and its events in ONE Neon transaction (forced RLS, `org_id` on every row). A per-company advisory lock makes event order equal commit order, so a poller never skips an event.
- **Queue.** After the commit, one message goes to `order-events-step-15`. If the queue is down the order still succeeds and the event stays in Neon, so polling still sees it. Failed deliveries go to `order-events-step-15-dlq`.
- **Subscriptions** live in each person's `UserState` Durable Object (`org:<orgId>:user:<userId>`): URL, secret, last 200 delivered ids (duplicate drop). Neon only holds a roster (no URL, no secret).
- **Delivery.** Poll (`events/poll`, cursor = position in the company's own event log) and signed webhook (Standard Webhooks headers, HMAC-SHA256). The receiver URL is verified once with a challenge echo. Push streaming is not offered (a stateless Worker cannot hold connections).
- **Tenancy.** Company, user and role come from the verified token. Membership is re-read from D1 at DELIVERY time; a removed member gets a `terminated` message and their subscriptions are deleted. No tool or event method takes a company or user id.
- **Fallback tool.** `list_recent_events` (read-only) for clients without Events. Each event comes with a fixed next-step sentence, e.g. a threshold event suggests `generate_sales_report`.
- **Threshold event** fires once per month when the month total crosses `company_settings.sales_threshold` (0 = off). Dedupe key `thr:<month>:<threshold>`.
- Event payloads carry ids, totals and a customer name only, never an email, and are treated as untrusted data.

## Live results
- Two orders created in my company (ids 501 and 502). Neon shows two `order.created` events, both marked dispatched by the queue within ~6 seconds.
- `claude.png` and `chatgpt.png` show the connector and `list_recent_events`.
- **Honest limit:** neither Claude nor ChatGPT offers the MCP Events extension yet, so `events/poll` and webhook delivery are proven by my tests (28 events tests, 544 in total), not by a live client.

## Tests
`npm test`: 544 pass. Events tests cover tenant isolation (as `stockroom_app`, without RLS, with no company set), duplicate delivery, revoked members, retry on 5xx, bad callback URLs, cursor paging and expiry.

## Decisions and known gaps
- **New Neon project** `stockroom-step-15` (branch `step-15`, region us-west-2). The old project's 10 branches form one chain, so none could be freed without breaking a live step.
- **Hyperdrive** `learn-mcp-step-15`, caching off. I deleted the step-06 Hyperdrive (at my typed yes) to make room, so the live step-06 Worker no longer reaches its database.
- D1 and `BETTER_AUTH_SECRET` are shared with step 13/14 (Free plan limit).
- Webhook URLs: https, port 443, public-looking hostname only. A Worker cannot check the IP a name resolves to, so a hostname that points to a private address is NOT blocked. Known gap.
- Events are kept 30 days; an older cursor gets `truncated`. Webhook pushes retry 4 times, then the event is still pollable.
- Policy and product search (`search_sales_policy`, `find_products`) are not set up on this branch (embeddings not run).

## Defence recording
Link: TODO (add after recording)
