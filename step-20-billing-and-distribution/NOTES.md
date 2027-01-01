Live server: https://learn-mcp-step-20.tj-yazman.workers.dev/mcp  (deployed 1 Jan 2027, version a6ed63d6; `/healthz` answers `learn-mcp-step-20`, `production`)

# Step 20: Billing and distribution: notes

**Done when:** a company's plan and monthly usage are enforced on the server on every tool call, a test-mode Stripe purchase changes only that company's plan through a signed webhook, and no company can change, spend or read another company's plan or usage, with the billing attack tests passing before anything is deployed.

(Write this sentence again in your own words before you commit. It is the yes-or-no test for the step.)

## What was built

- Three plans (Free 100 uses a month, Pro $29 with 500, Team $99 with 5,000) in code: `src/billing.ts`. Imports and reports need Pro or Team.
- One check before every tool, in the guard (`src/guard.ts`): scope, then plan feature, then the company's counter (a Durable Object named `org:<orgId>`), then the rate limit. A call that does not do its work gives its uses back.
- `upgrade_plan` (admins only) creates a Stripe Checkout page for the signed-in company and records the session in D1. A client that can open links gets a URL-mode elicitation; every other client gets the plain link. The plan changes only when Stripe's signed webhook arrives (`POST /stripe/webhook`, `src/billing-store.ts`, `src/stripe.ts`).
- `get_my_plan` and a plan card (`widgets/plan`): plan, usage, reset date, what is included. No checkout inside it.
- A year-long report asks the user to type `CONTINUE` first, in words that say how much of the month it uses.
- A cancellation while an import or a report is queued stops it at its next run-time check.
- Public pages `/plans`, `/billing/success`, `/billing/cancelled` (static, no company data).
- `BILLING.md` (what stops which attack, known limits), `DISTRIBUTION.md` (checklist, privacy and terms drafts, test account plan, what is missing), Python twin in `python/` (git-ignored study copy).

## Where this differs from the README (decide whether you accept it)

1. **Plans live in D1, not Neon.** The plan is read on every request next to the person's role, and the webhook has no signed-in person to carry a company id; D1 already holds both membership and tier. The cost: D1 has no row-level security, so isolation here rests on every query being keyed by the company id, and on the tests. Neon would give forced RLS but a Neon transaction on every call, and would break the tests that say non-database tools never open Neon.
2. **Stripe products and prices are written inline** (`price_data`) when a Checkout session is created, so nothing has to be created in the Stripe dashboard first. You still create the test-mode keys and the webhook endpoint.
3. **No new Neon branch, Hyperdrive or D1** (all at their Free-plan limits): step 20 reuses step 18's branch and Hyperdrive and step 13's D1 (it adds only D1 tables, no Neon tables). New: four queues, a Workflow name and the `learn-mcp-step-20` Worker.
4. **The Tasks path cannot ask the cost question**, so a large task is refused with a pointer to `start_sales_report`. Neither Claude nor ChatGPT offers Tasks today.

## Checks run (all in the cloud container, none against the live server)

| Check | Result |
| --- | --- |
| `npm test` | 795 passed, 37 files (703 inherited from step 19, 92 new) |
| `npm run typecheck` (server and widgets) | clean |
| Python twin | 6 passed |
| Mutation checks: break one safety rule at a time | each was caught by a test: plan check at run time, duplicate-event check, event order (checkout and subscription), admin check, counter limit, feature gate, signature check |
| Bugs the new tests found while building | a task that threw while starting kept its charge; two paid checkout pages could swap a company's subscription; the webhook read a huge body before refusing it. All fixed |

## Second review (another AI, fresh eyes) and what I did with it

A different AI read the code (no grades, no secrets) and returned four findings. I checked each one against the code before changing anything.

| Finding | My verdict | What changed |
| --- | --- | --- |
| HIGH: usage counter read then write is not atomic | **Not a bug as stated.** Inside one Durable Object, no other request runs while a storage read or write is in progress (input gate), and `charge` has no other `await` between its read and its write. The existing test sends 20 calls at once at a limit of 10 and exactly 10 pass. The reviewer did not run the tests | BILLING.md now explains why it is safe |
| MEDIUM: two different events in the same second | **Partly right.** Only a payment event could bring a plan back, and only after a cancellation in the same second as the payment, which is very unlikely. Still, ties were settled by arrival order | Ties now go to ENDING: a payment needs a strictly newer event, and a cancelled subscription never returns from a non-cancel update. Three tests, each checked by a mutation |
| MEDIUM: two checkout requests at the same moment make two pages | **Right.** I had only logged it as a known limit | One payment page per company, claimed atomically in the company's Durable Object before Stripe is called; a repeat gets the same page; the page expires after 31 minutes. Ten-at-once test creates exactly one page |
| LOW: webhook does not reject live-mode events; missing subscription id | **Right** | `livemode` required and live events ignored; a paid checkout without a real `sub_` id grants nothing (it could never be cancelled) |

## Grades (Claude's, with evidence; the tests decide, not these)

| Area | Grade | Evidence | Gap that keeps it below 9.5 |
| --- | --- | --- | --- |
| Correctness | 9.2 | 795 tests, mutation checks, README's six attack tests all present; then a real Stripe test purchase, upgrade and cancellation on Claude and ChatGPT, with the database rows matching | The one-page-per-company rule, the same-second tie rule and the live-mode check were added after the live purchase and are covered by tests only (the limit and tenant split were re-checked live on the redeployed version). `upgrade_plan` in Claude reported a timeout although the plan changed |
| Security and tenant isolation | 9.2 | A-cannot-change-B tests for webhook, usage counter, upgrade and cancellation; signature, replay window, constant-time compare; test-mode key enforced and live events ignored; only checkout.stripe.com links; one payment page per company; same-second ties settled toward ending; an unsigned fake webhook got 400 on the live Worker; a second AI review fixed or explained every finding | D1 has no RLS (see 1 above); the webhook has no rate limit of its own; pages made before the one-page rule could still both be paid (manual refund) |
| Clarity | 9.0 | each file starts with why; BILLING.md maps attack to test; Python twin | the guard now does five jobs and is dense; test files repeat an `rpc` helper |

Three rounds were used (build, then review and fix, then the second-AI review and fixes), which is the method's maximum. Gaps are written here on purpose, as the method allows.

## What I could not verify

- (Done since: a real Stripe test-mode purchase and cancellation worked; both Claude and ChatGPT drew the plan card. Claude said the upgrade call timed out although the plan changed, so the URL-mode path there is not proven clean.)
- The review fixes (one payment page, same-second ties, live-mode events) are covered by tests, but were written after the live run and need a redeploy to be live.
- Workers Free plan CPU (10 ms): this step adds one D1 read per request and one Durable Object call per tool. Not measured.
- That `wrangler d1 migrations apply` applies `0004_billing.sql` cleanly to step 13's D1 (check with `migrations list` first).
- Anything in Claude's submission page and OpenAI's guidelines pages that was not read (see DISTRIBUTION.md).

## Deploy and test (you run these; see the thread for the exact commands)

| Item | Result |
| --- | --- |
| Stripe test keys and webhook endpoint created | Done 1 Jan 2027. Sandbox (test mode) secret key `sk_test_...`; webhook destination `stockroom-step-20` with the four events. Nothing real charged. |
| D1 migration applied | Done. `0004_billing.sql` applied to the shared D1 (`learn-mcp-step-13-auth`) before deploying; tables `company_billing`, `billing_checkouts`, `billing_events` and their indexes exist. |
| Secrets set, deployed, `/healthz` says step-20 | Done. Four secrets set; `/healthz` ok; `/plans` 200; unsigned fake webhook call got 400. |
| Claude: limit reached, upgrade, `get_my_plan` after upgrade (`claude.png`) | Free plan card (100 left), `upgrade_plan` gave a Stripe sandbox checkout, paid with the test card, then `get_my_plan` showed Pro, 500 left. D1 shows `pro`, `active` and one `checkout.session.completed` event. Not tried live: reaching the limit (needs 100 uses). Claude said the upgrade call had "timed out on its side" but the plan had changed. |
| ChatGPT: the same (`chatgpt.png`) | `get_my_plan` showed Pro, 500 left, role Admin, for the same company. The purchase itself was made through Claude only. |
| Live limit and second company (`npm run live:billing`, version 52799584) | Done 1 Jan 2027, 8 of 8 checks passed on the deployed Worker. Two new accounts, each its own company: Ana's first 100 calls worked and the 101st was refused with "Plan limit reached"; her plan card still worked at the limit (100 used, 0 left); Zed still had 0 of 100 used and his tools worked; Zed sending Ana's company id changed nothing and his calls counted against his own company. |
| Cancellation tried from the Stripe dashboard | Done 1 Jan 2027. Cancelled the test subscription immediately in Stripe; a minute later both Claude and ChatGPT showed Free, 100 left, no imports or reports (`claude-cancel` and `chatgpt-cancel` screenshots). |

## Reflection (three lines, in your own words)

1. What did Claude get wrong or leave out more than once in this step?
2. What was missing from the prompt that would have saved a round?
3. Which check caught a real problem, and what would you have shipped without it?
