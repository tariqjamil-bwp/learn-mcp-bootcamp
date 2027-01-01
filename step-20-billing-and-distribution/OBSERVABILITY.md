# Where to look when something breaks

All of it is in the Cloudflare dashboard: **Workers & Pages**, then **learn-mcp-step-18** (or **learn-mcp-step-18-staging**), then **Observability** (logs and traces) or **Metrics**.

| Question | Look at |
| --- | --- |
| Is it broken for everyone? | Metrics: errors, CPU time, requests |
| Which tool fails, for whom, and why? | Logs: filter `event = tool_call`, group by `error_type` |
| Why is it slow? | Traces: open one slow request and find the longest bar |
| Did a background job die? | Logs: `event = queue_message` or `workflow_run` |
| Who changed something? | The D1 table `audit_log`, kept longer than the logs |

## The log lines

Each is one line of JSON, so every field can be filtered and counted.

| `event` | When | Fields |
| --- | --- | --- |
| `tool_call` | once per tool call | `tool`, `user`, `org`, `role`, `result`, `error_type`, `duration_ms`, `args` |
| `queue_message` | once per queue message | `queue`, `org`, `result`, `error_type`, `attempts`, `duration_ms` |
| `workflow_run` | when a report run ends | `workflow`, `org`, `report`, `result`, `error_type` |

`error_type` says where to go next:

| Value | Meaning | Do this |
| --- | --- | --- |
| `invalid_request` | unknown tool or bad arguments, never reached a tool | many of these: the tool description or schema is unclear |
| `missing_scope` | the client was not given this permission | reconnect and allow it |
| `not_allowed` | the person's role does not allow it | working as intended |
| `rate_limited` | too many calls in a minute | look for a client that loops |
| `refused` | the tool said no with a reason (unknown customer, empty draft) | normal in small numbers |
| `database` | Neon or Hyperdrive failed | open the trace, then the Neon status |
| `search` | the embedding model did not answer | check Workers AI usage limits |
| `exception` | a bug | open the invocation and read the stack trace |

## Never in our log lines or spans

Argument values (only their names), emails, names, tokens, SQL parameters and raw database messages. A Postgres error can quote a customer's email, so only its code is kept. Row-level security does not protect logs: whoever can open the dashboard reads every company's lines. `tests/integration/logs.test.ts` and `test/spans.test.ts` check this.

Cloudflare adds its own record of each request, with the address and request details, which can include the caller's IP. Query strings are removed (`redact_query_string`), because they carry sign-in codes.

## The trace

One request is one trace. The spans we add ourselves, inside the ones Cloudflare makes:

```
POST /mcp
  tool create_order
    db transaction
      db SELECT
      db INSERT
    queue send ...
```

Other spans: `queue process ...` for the consumer and `workflow ...` for report runs. An import makes at most 25 statement spans; the rest are only counted in `db.statement_count`.

## Red traces that are not a fault

- `not authorized: SQLITE_AUTH` on sign-in and `.well-known` requests: the sign-in library lists the D1 tables first, and D1 refuses to describe its own internal one. The request still answers 200. Look at the status of the request, not only at the colour. These lookups are also why such a request takes over a second.
- `missing_scope` and `refused`: the server said no on purpose. The read-only eval token causes many of them.

## Useful searches

- One person's calls: `event = tool_call` and `user = <id>`
- Slow tools: `event = tool_call`, 95th percentile of `duration_ms`, grouped by `tool`
- Failures by cause: `event = tool_call` and `result != ok`, count, grouped by `error_type`

Live lines in a terminal: `npx wrangler tail learn-mcp-step-17 --format pretty`

## Limits

- Logs and traces are kept for a few days on the Free plan, and there is a daily allowance. Every request is recorded now (`head_sampling_rate` is 1). On a busy server, lower the rate in `wrangler.jsonc`.
- `duration_ms` can show 0 for pure calculation: the Workers clock only moves when the code waits for something outside, such as a database. That is a security feature of Workers.
