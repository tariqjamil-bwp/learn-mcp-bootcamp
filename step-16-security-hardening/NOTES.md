https://learn-mcp-step-16.tj-yazman.workers.dev/mcp

# Step 16: Security hardening

Worker `learn-mcp-step-16`, built on step 15. The full threat model, each risk, its fix and the test that proves it are in [SECURITY.md](SECURITY.md).

## What I added

- **Confirmations for destructive tools** (`remove_member`, `clear_draft`, `add_policy_document`, `approve_report`). The first call changes nothing. A client that supports elicitation shows a form that asks the person to type a word. Other clients get the two-call fallback: a sealed token plus the typed word. The seal is HMAC-SHA256 (`CONFIRM_SECRET`), bound to company, user, tool, arguments and a 5-minute expiry.
- **Scopes per tool**: `sales:read`, `sales:write`, `company:admin`, checked in one guard around every tool and the tasks/events requests. The role is still checked separately. `SCOPES_ENFORCED` is the off switch.
- **Token audience**: tests show a genuine token made for another server, with no audience, expired, or from another issuer, is refused with 401.
- **Untrusted data**: results that carry stored text end with a reminder that it is data. A test shows an injected instruction in a customer or order text comes back only as a value and causes no write.
- **Read limit** of 120 calls per user per minute (writes already had 20), and an **audit log**: one log line per call, plus a D1 table `audit_log` for changes, refusals and pending confirmations. Argument values are never logged.
- **Secrets**: a test checks logs and results never contain them, and that no source file holds a database URL with a password. Rotation steps are in SECURITY.md.
- Python twin of the confirmation seal: `python/confirm_seal.py` (24 pytest pass in the whole python folder).

## Tests

`npm test`: 26 files, 575 tests pass (544 from step 15 plus 31 new: `test/hardening.test.ts`, `test/audience.test.ts`). The older tests call the four destructive tools through a helper that answers the confirmation like a user.

## Live check

- Claude: it supports elicitation, so `clear_draft` showed a real form ("requests your input"). A wrong word (`clear`) was refused (Claude shows it as "Failed") and the draft stayed; the right word CLEAR then cleared it. See `claude.png`.
- ChatGPT: it has no confirmation form, so it used the two-call fallback. It showed the summary, asked me to type CLEAR, would not accept lowercase `clear`, and cleared the draft only after `CLEAR`. See `chatgpt.png`.
- The audit table recorded each step (`needs_confirmation`, the wrong word as `error`, then `ok`), read back with `wrangler d1 execute`.
- `injection-test.png`: the injected-instruction and replay tests passing.

## Resources

New for step 16: queues `order-imports-step-16` and `order-events-step-16` (each with `-dlq`), Neon branch `step-16` (child of `step-15`), Hyperdrive `learn-mcp-step-16` (caching off, origin checked), secret `CONFIRM_SECRET`. Reused: D1 `learn-mcp-step-13-auth` (the account is at the D1 limit; step 16 added the `audit_log` table, migration `0003`) and the `BETTER_AUTH_SECRET` of step 13. I deleted the step 07 Hyperdrive to make room, so the step 07 Worker can no longer reach its database.

## Known limits (also in SECURITY.md)

- The two-call fallback passes through the model; real elicitation forms (Claude) are the stronger path.
- A confirmation token can be reused for the same user and same arguments inside 5 minutes.
- Scopes depend on the client asking for them; `SCOPES_ENFORCED` can be switched off.
- Webhook addresses are checked by shape, not by IP at connect time (from step 15).
- The sign-in secret is shared with steps 13 to 15 and is short; rotate before a real launch.
