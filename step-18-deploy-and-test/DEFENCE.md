# Step 18 project defence: what to show, and what you may be asked

Up to five minutes, in your own words, not read from a script. Four things must be in it ([SUBMITTING.md](../SUBMITTING.md#10-defend-your-project)). Suggested order and time:

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | The production `/mcp` connected in Claude, and one answer (for example "Show me our latest orders") with the table drawn | "This is the server running in production. Stockroom's sales manager can ask this in Claude or ChatGPT." |
| 1:00 | **One tool end to end**: `list_orders`. Claude calls it, the Worker checks the token, finds the company and role in D1, opens a Neon transaction with that company's id, row-level security filters the rows, the screen draws | Name the file for each hop: `src/index.ts`, `tenant.ts`, `db.ts`, the RLS migration, `widgets/orders-table`. |
| 2:30 | **One tenant-isolation decision**, and where it is enforced | Pick ONE and explain why (below). |
| 3:30 | **One change you made** that Claude did not suggest, or one suggestion you refused | Your own words. Candidates: a decision from NOTES.md that you chose (production as the top level, no enterprise binding, evals only on staging), or something you changed while testing. If you cannot honestly say "I decided this", say what you would change and why. |
| 4:30 | The pipeline: a green run with the Approve button, and RELEASE.md's rollback | "A bad release is one command away from gone." |

## Tenant-isolation decisions you can explain (choose one)

1. **The company comes only from the verified token, and role is re-read from D1 on every request.** No tool takes a company id. A person removed from a company is refused on their next call even though their token has not expired. (`resolveTenant`, `tests/integration/two-users.test.ts`, "a company Zed left is closed at once".)
2. **Row-level security is forced in Postgres.** If a query forgot a `WHERE org_id`, the database still returns only that company's rows. (`db/migrations/0007_row_level_security.sql`, `test/matrix.test.ts`.)
3. **Staging and production share nothing.** Different Worker, D1, Neon branch, Hyperdrive, KV, queues, Workflow and `BETTER_AUTH_SECRET`; `test/release.test.ts` fails if a line is copied across, and `live:isolation` proves a staging token and account are refused on production.
4. **Hyperdrive caching is off**, because its cache cannot see the company and could serve one company another's rows.

## Questions you may be asked

| Question | Short answer |
| --- | --- |
| Why staging at all? | A release must be proved on something that is not the customers' data. Staging has its own databases, so a broken migration or a test company can't touch production. |
| What stops a bad release reaching customers? | Four gates: tests, the staging deploy check, the live isolation check plus the 30 evals (under 90% blocks), and a person pressing Approve. |
| Why can the eval pass rate be 90% and not 100%? | A model answers differently from run to run. The baseline is 30 of 30. A drop to 26 means a description probably got worse. |
| Why do evals use a read-only token? | The prompts include "remove this person". The server refuses every write for that token, so the choice is measured and nothing changes. |
| What does a rollback undo and not undo? | It puts the old code back in seconds. It does not undo database changes, secrets, queue contents or Durable Object migrations. That is why migrations must work with both old and new code. |
| Why not a gradual rollout in CI? | A Durable Object resets when it moves version, and a release that changes a Durable Object class can't be rolled out gradually. It stays a manual choice for risky releases. |
| Why does production reuse step 13's D1? | The Free plan had no free D1 slot. The cost is a shared sign-in database and one shared secret; the fix is a production D1 of its own. |
| How do you know which version caused an error? | `/healthz` and every log line carry the Cloudflare version id, so a filter on the new id shows errors only the new code produced. |
| What did you not test? | Say it plainly: whatever is still "not run" in TEST-PLAN.md and TO FILL in NOTES.md. Judges ask for honesty more than for green. |
| Where could one company still see another's data? | Logs: row-level security does not protect them, so log lines hold ids and counts, never values. The shared D1 holds all companies' membership; it is protected by the role check, not by RLS. |
