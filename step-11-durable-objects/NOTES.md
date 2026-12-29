https://learn-mcp-step-11.tj-yazman.workers.dev/mcp

# Step 11 notes: per-user state with Durable Objects

> Checked live on 2026-12-30 in Claude (web) and ChatGPT. A draft order built over several messages survives a new chat, submits into Neon, and the write-call limit refuses the 21st call with a clear message.

## What was built
- **`UserState` Durable Object** (`src/user-state.ts`), one per signed-in person, named `org:<orgId>:user:<userId>`. SQLite-backed (the Free plan only allows that kind). It holds:
  - a **draft order** (customer email plus up to 20 lines, each product once; adding the same product again adds to its quantity, up to 1000 units per line);
  - a **write-call counter** for the limit;
  - an **alarm** that clears a draft nobody touched for 24 hours.
- **Four new tools**: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`. `view_draft` is read-only; `clear_draft` is marked destructive (it deletes the draft) and idempotent; `add_to_draft` and `submit_draft` are writes and not idempotent.
- **`submit_draft`** runs in three steps: `beginSubmit` (checks the draft and puts a 60-second lock on it), the existing `createOrder` SQL in Neon, then `finishSubmit` (only now is the draft deleted). If saving fails the lock is released and the draft stays, so the person can fix it and try again. Two submits at the same moment create one order.
- **Rate limit**: at most 20 write calls per person per minute, checked first in every write tool (`create_order`, the three draft writes, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member`, `add_policy_document`). Reads are never counted. The error says what happened and how many seconds to wait. If the counter itself can't be reached the tool refuses (fails closed).
- `/mcp` is still stateless (`createMcpHandler`). The Durable Object holds application data behind the verified user, not an MCP session. This is the difference from the old `McpAgent` pattern (one object per MCP session).

## Tenant isolation decisions
- **The object name comes only from the verified token** (`userObjectName` in `src/tenant-names.ts`). No tool takes a user or company id, and the new tools use strict schemas that refuse `user_id` or `org_id`.
- **The company is part of the name**, so the same user id in two companies is two different objects. Neither part may contain `:`, so one name can never fake another.
- **Per person, not per company**: one rep's draft is invisible to a colleague in the same company, and the limit is counted per person.
- The draft holds only product names, quantities and a customer email. Prices and the customer are looked up in Neon, with row-level security, at submit time, by the existing `create_order` code.
- Error messages for the model are short and safe; Durable Object failures log only the error name.

## Tests
- `npm run typecheck` clean; `npm test`: 388 tests in 19 files pass (`test/draft.test.ts` is new with 23 tests on real Durable Objects, plus 2 new name tests).
- They cover: same user id in two companies never shares an object; no tool lets the caller choose the object; draft merge and limits; submit saves and then clears; a failed save keeps the draft; two submits at once make one order; 20 writes allowed and the 21st refused; every write tool is limited and reads are not; per-person counting; the window resets after a minute; fail closed; the alarm clears an old draft and keeps a fresh one.
- I checked the name test by breaking it on purpose (name without the company): 14 tests failed.
- Python study twin in `python/` (git-ignored, not submitted): 7 pytest tests.

## Deploy
- Worker `learn-mcp-step-11`, own D1 `learn-mcp-step-11-auth`, own Neon branches `step-11` (live) and `step-11-dev`, own Hyperdrive `learn-mcp-step-11` (caching off).
- Demo company seeded with `npm run seed:live` (20 customers, 13 products, 125 orders).

## Client checks (live Worker, demo company)
| Check | Claude | ChatGPT |
| --- | --- | --- |
| Draft built over several messages (5 Sugar, +2 Cooking Oil, +10 Sugar = 15 Sugar, 2 Oil) | yes (`claude.png`) | yes (`chatgpt.png`) |
| Draft still there in a brand-new chat, then submitted | yes (`claude-submit.png`, order `MCP-C8DDE023`, total 3,790) | yes (`chatgpt-submit.png`, order `MCP-A0349E6F`) |
| Write limit refuses with a wait time | yes (`claude-ratelimit.png`: 20 allowed, 21st refused, "Wait 21 seconds") | yes (`chatgpt-ratelimit.png`) |

## Honest gaps and things I learned
- **Claude and ChatGPT share one draft** because it is the same signed-in person. My first ChatGPT run showed 35 Sugar: Claude's limit test had left 20 Sugar in the draft, and ChatGPT added 15 on top. That order (`MCP-A0349E6F`, 7,190) therefore includes 20 stray units of demo data. I cleared the draft and redid the ChatGPT screenshot.
- **The limit is a fixed one-minute window.** In the ChatGPT limit test 23 calls got through, not 20: its earlier submit had opened a window that ended a few seconds into the test, so 3 calls counted in the old window and 20 in the new one. Each window is exact. A sliding window would remove the 2x burst at a boundary; I kept the fixed window because it is simpler and the README asks for "20 per minute".
- If the Worker dies after Neon saved the order but before the draft is deleted, the draft stays locked for 60 seconds and a retry after that could create a second order. An idempotency key on the order would close this; not built.
- The enterprise Hyperdrive in `wrangler.jsonc` is step 10's, because the Cloudflare account is at its limit of 10 Hyperdrive configs. Step 11's own D1 has no enterprise company, so nothing uses it. Before adding one, delete an old Hyperdrive and create `learn-mcp-step-11-enterprise`.
- No second-company live test. Cloudflare dashboard view of the Durable Object not captured.
