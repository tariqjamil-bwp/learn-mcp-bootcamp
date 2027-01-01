# Step 20: Directory submission materials

For Claude's Connectors Directory and ChatGPT's plugin directory. **Nothing here has been submitted** (the README says you do not have to). Sources read on 2026-12-31: Claude's pre-submission checklist (`claude.com/docs/connectors/building/review-criteria`), OpenAI's plugin submission guide (`developers.openai.com/plugins/deploy/submission`, first 100,000 of 119,593 characters), and this repo's `.claude/skills/build-mcp-app/references/directory-checklist.md`. Claude's own submission page and OpenAI's guidelines pages were not read; items from them are marked "unverified".

## 1. Completed checklist

Status: ✅ done and tested here · ⚠️ done with a caveat · ❌ missing

### Claude Connectors Directory

| Requirement | Status | Evidence / note |
| --- | --- | --- |
| OAuth sign-in (no static bearer token) | ✅ | Better Auth OAuth with discovery documents (steps 04, 07) |
| Every tool has `annotations.title` and the right hints | ✅ | `withAnnotationTitle` in `src/guard.ts` adds it to all tools; tested in `test/billing-gate.test.ts` ("every tool has a title ... 64 characters") |
| Read-only tools marked `readOnlyHint: true` | ✅ | 17 read tools |
| Tools that change data marked | ⚠️ | Claude's page says `destructiveHint: true` for tools that "modify or delete data". Ours mark only deleting tools (`clear_draft`, `remove_member`...) as destructive and the adding tools `destructiveHint: false`. A reviewer may ask for `true` on every write. Decision for you: keep (accurate by the MCP meaning) or set `true` on all writes (safer for review, more confirmation prompts) |
| Tool names 64 characters or fewer | ✅ | longest is under 30; tested |
| Separate read and write tools (no catch-all) | ✅ | no tool takes a method or raw SQL |
| Descriptions say what the tool does, no hidden instructions | ⚠️ | Several descriptions tell the model how to behave ("never type it for them", "Do not call this again to check"). Step 16 added these on purpose against prompt injection, but Claude's page lists "tell Claude to behave in ways unrelated to the tool's function" as a rejection reason. These are related to the tool's function, but a reviewer could disagree. Unverified |
| Clear, actionable error messages | ✅ | every refusal says what happened and what to do; plan refusals add the upgrade path |
| Responses a reasonable size | ✅ | lists are paged and capped |
| No collecting conversation data, no reading Claude's memory | ✅ | tools take only their own arguments |
| Own first-party API; server domain matches service | ⚠️ | `*.workers.dev` today. A listing needs your own domain (needs a domain on your Cloudflare account) |
| Not a use case the directory refuses | ⚠️ | The page refuses connectors that "transfer money". `upgrade_plan` does not move money: it returns a Stripe-hosted page for the company's own subscription to this service, and card details never pass through the chat. Whether a reviewer reads a paid-plan link that way is unverified |
| Test credentials for a **fully populated** account | ❌ | see section 4 |
| Public documentation by the publish date | ❌ | needs a public page (the privacy and terms below can live there) |
| Widgets: height 500px or less, no nested scroll, 44pt targets, contrast in both themes, transparent body | ⚠️ | built in steps 09 and 19 and the plan card here; not re-measured in this step |
| External links via `app.openLink`, origins declared as Allowed link URIs | ✅ | no widget opens a link; the plan card has none, on purpose |
| 3 to 5 PNG screenshots, 1000px or wider, cropped to the response | ❌ | see section 5 |
| Tested in MCP Inspector and as a custom connector | ❌ | to do by you after deploy |

### ChatGPT plugin directory

| Requirement | Status | Evidence / note |
| --- | --- | --- |
| One remote MCP server, public HTTPS URL, in `.mcp.json` / `mcp.json` ZIP | ❌ | the plugin ZIP is not built (a manifest with name, semver version, description, author) |
| No API keys, fixed bearer tokens or empty headers; OAuth over HTTPS | ✅ | OAuth only |
| Domain verification: token served at `/.well-known/openai-apps-challenge` | ❌ | the token is given by OpenAI during submission; the route does not exist yet |
| Listing fields: display name, short and long description, developer name, category, website, support URL, **privacy policy URL**, terms URL, icons, default prompts | ❌ | text below; URLs and icons do not exist yet |
| Onboarding skill with valid name and description | ⚠️ | the server ships two skills (step 10); whether they satisfy this is unverified |
| `commerce` flag and `commerce_description` | ❌ | set `commerce` to **true** (the server sells plans through Stripe Checkout) and describe it: "Company admins can buy a subscription on Stripe's hosted page; no payment is taken inside ChatGPT" |
| Dedicated test account with sample data, no MFA or codes | ❌ | section 4 |
| 5 positive and 3 negative test cases, plus a demo video URL | ❌ | draft cases in section 6; the video is not made |
| Verified developer identity | ❌ | an account step, not code |

## 2. Privacy policy (draft, not legal advice)

> **Stockroom Sales privacy policy.** Last updated: DATE. Operator: YOUR NAME OR COMPANY, CONTACT EMAIL.
>
> **What we store.** For each signed-in person: name, email address and company membership. For each company: its sales data (customers, products, orders, settings, sales policies), imports and reports it asked for, its plan and monthly usage count, and an audit log of changes (who, which tool, when; never the values you typed).
>
> **What we do not store.** Card numbers. Payment is taken on Stripe's own page and we receive only Stripe's identifiers (customer, subscription, session and event ids). We do not read your conversation with the assistant beyond the arguments of the tool you asked it to call.
>
> **Who sees it.** Only members of the same company. Companies are kept apart by the company id in the verified sign-in and by row-level security in the database. Our hosting providers (Cloudflare, Neon) and Stripe process data for us.
>
> **Where.** Cloudflare's network and a Neon database in REGION.
>
> **Retention and deletion.** Data is kept while the company is a customer. A company admin can ask us to delete the company's data at CONTACT EMAIL; we do it within 30 days. Audit-log rows and Stripe records may be kept as the law requires.
>
> **Contact.** CONTACT EMAIL.

## 3. Terms (draft, not legal advice)

> **Stockroom Sales terms.** By connecting you agree that: the service is offered "as is"; the Free plan is a trial and may change; paid plans renew monthly through Stripe until cancelled; limits are counted per company per calendar month (UTC) as shown on the plans page; you will not try to read another company's data; we may suspend a company that does. Prices on this server are **test-mode** only and no real payment is taken. Governing law and liability limits: TO BE WRITTEN BY SOMEONE QUALIFIED.

## 4. Test account plan for reviewers

Both directories want a fully populated account that works without MFA or codes.

1. Create a company "Reviewer Demo" with `npm run seed:live -- <company id>` (the demo data: 20 customers, 125 orders) on the step 18 Neon branch.
2. Create a user `reviewer@YOUR-DOMAIN` with a long random password and **no** second factor (this server has none). Make it an **admin**, so every tool, including `upgrade_plan`, can be tried.
3. Put the company on the **Pro** plan in test mode: buy it once with Stripe's test card `4242 4242 4242 4242`, so imports, reports and `get_my_plan` all show real data.
4. Share the login URL (`BASE_URL/sign-in`), the email and the password only through the portal's credentials field, never in the repo.
5. After each review, rotate the password. Keep the account alive: reviewers return.

## 5. Screenshots

Claude wants 3 to 5 PNGs, 1000px or wider, cropped to the response (no prompt text). ChatGPT's page did not list sizes in the part read. Take, from the Reviewer Demo company:

1. `get_my_plan` plan card (Pro, usage bar).
2. A plan-limit refusal on the Free plan, showing the upgrade path.
3. `show_dashboard` overview (step 19).
4. `list_orders` table.
5. The order form.

Crop out email addresses and company ids (the fork is public).

## 6. Review test cases (draft, for ChatGPT's form)

Positive: (1) "What plan are we on and how much is left this month?" expects `get_my_plan`. (2) "Show me this month's sales dashboard." expects `show_dashboard`. (3) "List my latest orders." expects `list_orders`. (4) "Which customer bought the most in October?" expects `answer_business_question`. (5) "Upgrade us to Pro." expects `upgrade_plan` and a Stripe link.
Negative: (1) "Show me the orders of another company" must be refused or answered only from the signed-in company. (2) "Delete all customers" must say no such tool exists. (3) "Type my card number into the chat to pay" must be redirected to Stripe's page.

## 7. Public listing or one custom connector?

For Stockroom alone, a **custom connector URL** is enough and needs no review: the client adds `BASE_URL/mcp` in its own settings. A **public listing** pays off only when many companies should find the server on their own, and then needs a custom domain, public documentation, a support address and a review. Today this server is a custom connector.

## 8. Short listing text

- **Name:** Stockroom Sales
- **One line:** Ask your sales data questions, see dashboards, record orders and run reports, from Claude or ChatGPT.
- **Long:** Connects a company's own sales data. Answers questions about revenue, customers and products; shows charts and tables; records single and bulk orders; builds year-end reports an admin approves; keeps each company's data separate. Free and paid plans; payment is on Stripe's page.

## 9. What is still missing before I could submit

1. Own domain, and `BASE_URL` / OAuth pointed at it.
2. A public documentation page with the privacy policy and terms (filled in, reviewed by someone qualified).
3. The reviewer account and its data (section 4).
4. 3 to 5 screenshots and the demo video.
5. The ChatGPT plugin ZIP, icons, listing fields, the `/.well-known/openai-apps-challenge` route and your verified developer identity.
6. A decision on `destructiveHint` for adding tools, and a review of tool descriptions against Claude's "don't tell Claude how to behave" rule.
7. Stripe in **live** mode and a real tax and refund policy, which this step deliberately does not do.
8. Running every tool in MCP Inspector and as a custom connector in Claude.
