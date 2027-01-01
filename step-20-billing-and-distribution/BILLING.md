# Step 20: Billing, plans and the checks that protect them

What stops a company from getting more than it paid for, and what stops one company from touching another's plan. Every row names the test that proves it (`npm test`; billing tests are `test/billing-gate.test.ts`, `test/billing-webhook.test.ts`, `test/billing-cancel.test.ts`, plus the Tasks path in `test/tasks.test.ts`).

## The plans (src/billing.ts)

| Plan | Price (Stripe test mode) | Uses a month | Includes |
| --- | --- | --- | --- |
| Free | $0 | 100 | everyday tools |
| Pro | $29 a month | 500 | everyday tools, bulk imports, sales reports |
| Team | $99 a month | 5,000 | the same as Pro, with room for many reports |

A "use" is one tool call. A bulk import costs 5. A sales report costs 10 plus 5 for each month it covers (a year is 70). `get_my_plan`, `upgrade_plan` and `list_my_companies` cost nothing and are never blocked, so a company can always see why it was stopped and how to upgrade. The month is the UTC calendar month. The catalogue is code, not a table, so a price or limit change is reviewed like any other change.

**Why these limits:** an ordinary call is one Neon query and a few milliseconds of Worker time, so even a full Pro month costs us cents; a report reads every order of the period, so it is billed as the larger job it is. The Free limit is a trial, not a product.

## How a call is checked

```
request -> verified token -> company + role + PLAN read from D1 (index.ts, every request)
        -> guard: scope check -> plan check (feature, then the company's counter) -> read/write rate limit -> the tool
        -> the call did not do its work (refusal, error, "type CONTINUE")? the uses are handed back
```

- The **plan** is read from D1 on every request, like the role. Nothing the client sends can name a plan.
- The **counter** is one Durable Object per company, named `org:<orgId>`. It counts one call at a time, so 20 calls at once cannot pass the limit.
- A **large job** (10% or more of the month) first asks the user to type `CONTINUE`, in words that say how many uses it takes.
- **Payment** happens on Stripe's page, outside the chat. The plan changes only when Stripe's signed webhook arrives.

## What each attack runs into

| Attack | Stopped by | Test |
| --- | --- | --- |
| A member upgrades the company | `startCheckout` refuses unless the role (from D1) is admin; the tool also needs the `company:admin` scope | webhook: "a member who is not an admin is refused" |
| A fake webhook | HMAC-SHA256 signature, 5-minute window, constant-time compare; no secret configured = 503 | webhook: "the signature is the only credential" |
| A real webhook for company A's session claims company B | the company is found in OUR `billing_checkouts` row; metadata and `client_reference_id` are never read | webhook: "a session recorded for company A can never change company B" |
| The same event twice, even at once | `billing_events` primary key + `NOT EXISTS` in the same D1 batch | "five copies ... change it once" |
| An old event after a newer one | `last_event_created <=` in the same statement | "an older event arriving after a newer one" |
| Two different events in the SAME second (Stripe's clock has whole seconds) | ties go to ending: a payment needs a strictly newer event, and a cancelled subscription never comes back from a non-cancel update | "same-second tie", "a cancelled subscription does not come back" |
| A live-mode Stripe event | `livemode` is required and a live event is remembered and ignored | "an event from Stripe's LIVE mode" |
| A paid checkout with no real subscription id | ignored: without it a cancellation could never find the company | "without a real subscription id" |
| Two upgrade requests at the same moment | one payment page per company, claimed inside the company's own Durable Object BEFORE Stripe is called; a repeat gets the same page; the page itself expires after 31 minutes | "ten upgrade requests at the same moment create exactly ONE Stripe page" |
| Two paid checkout pages for one company (pages made before this rule, or Stripe retries) | the first subscription stays; the second is logged as a conflict | "two checkout pages that both get paid" |
| One subscription claimed by two companies | unique index on `stripe_subscription_id` | "one Stripe subscription cannot be claimed by two companies" |
| 20 calls at once past the limit | the Durable Object counter | gate: "twenty calls at once" |
| A Free company runs imports or reports | feature check before the tool, on the tool path and the Tasks path | gate and tasks tests |
| Cancel while work is queued | imports and reports re-read the plan at their run-time checks (`planAllows`) | `billing-cancel.test.ts` |
| A live Stripe key | `createCheckoutSession` refuses anything but `sk_test_` | webhook: "test mode only" |
| A link to a look-alike payment page | only `https://checkout.stripe.com/` URLs are returned | webhook: "only a checkout.stripe.com page" |
| The counter is down | counted calls fail closed with a clear message | gate: "a counter that cannot be reached" |

## Known limits (honest list)

- Changing or cancelling a paid plan needs Stripe's customer portal, which this step does not build. Cancellation reaches us only through the `customer.subscription.*` webhooks (test them with the Stripe dashboard or CLI).
- The one-page rule stops a second page from being MADE. If two pages somehow both get paid, the second subscription is logged as a conflict and must be refunded by hand in Stripe.
- While a payment page is open (up to 30 minutes) the company cannot start a page for a DIFFERENT plan; asking for the same plan returns the same page.
- Stripe's event clock has whole seconds. Ties are settled in favour of ending a plan, which is the safe side for the company's money, but it is a rule we chose, not the order Stripe sent them in.
- The counter is per Durable Object and exact. Why a read followed by a write is safe here: inside one Durable Object, while a storage read or write is in progress no other request is delivered to it (Cloudflare calls this the input gate), and `charge` has no other `await` between its read and its write. `billing-gate.test.ts` sends twenty calls at once at a limit of ten and exactly ten get through. The monthly reset is a calendar rollover on the next call, not a scheduled job.
- The read-rate limit (120 a minute, step 16) is a separate counter that lets read tools through if it is down. The monthly usage counter is not like that: it fails closed.
- A report already running when a company reaches its limit is not stopped by the limit (only by cancellation).
- The webhook has no rate limit of its own; every request without a valid signature costs one HMAC.
- Billing lives in D1, not Neon (the README says Neon): see NOTES.md for why.
