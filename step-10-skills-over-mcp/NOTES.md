https://learn-mcp-step-10.tj-yazman.workers.dev/mcp

# Step 10 notes: skills over MCP

> Checked live on 2026-12-29 in Claude (web) and ChatGPT. The tools work in both. Claude shows it used both skills; ChatGPT could not find them (see client checks and honest gaps).

Defence recording (required at step 10): link pending, to be added by Tariq in his own words.

## What was built
- **Two skills served by the Worker** with the SDK's `SkillsExtension` (`io.modelcontextprotocol/skills`, `src/skills/index.ts`). A client can call `skills/list`, `skills/get` and read the files with `resources/read`.
  - `monthly-sales-review`: the same text for every company. It says which tools to call and in what order, and how to keep screens short. It holds no company data.
  - `company-playbook`: built per request from the caller's own row in the new `company_playbook` table (sales targets, product terms, sign-off steps).
- **New admin-only tool `update_company_playbook`** (strict input, each field up to 600 characters). It bumps a version number, so the skill digest changes and a client that approved the old text must approve again.
- **New table `company_playbook`** (`db/migrations/0011_company_playbook.sql`): `org_id` primary key, row-level security enabled and forced, `TRUNCATE` revoked, a 600-character CHECK as a second guard.
- The long "how to show a screen" hints moved out of the `list_orders` and `get_sales_summary` descriptions into the skill.

## Tenant isolation decisions
- **The company comes only from the verified token.** The skill source reads it from `currentTenant()`, set once per request. No skill, tool or resource takes a company id, and the strict schema refuses an `org_id` field.
- **Per-company text is never shared.** The skill list and the skill files are marked `cacheScope: "private"` with a time to live of 0, so no shared cache can hand one company's playbook to another.
- **The shared skill is tested to contain no company data**, and an unknown or other-company skill address is refused.
- **Admin text is data, not instructions.** The playbook skill puts fixed instructions first and then every admin field as a quoted block (`> `) under "Company data", with a warning. Nothing from admin text goes into the skill name or frontmatter. This is the defence against prompt injection from a saved playbook.
- **Role is re-read from D1 on every request.** A member calling `update_company_playbook` gets a refusal.
- **Fails closed**: with no tenant on the request, the skill source returns nothing.
- Same two Hyperdrive bindings as step 09: the dedicated-database company uses `HYPERDRIVE_ENTERPRISE`, never the shared one.

## Tests
- `npm run typecheck` clean; `npm test`: 363 tests in 18 files pass (`test/skills.test.ts` is new with 17 tests; the matrix test now also covers `company_playbook` and `update_company_playbook`, with and without RLS).
- Migration `0011` applied to dev and to both live databases.

## Deploy
- Worker `learn-mcp-step-10`, own D1 `learn-mcp-step-10-auth`, own Neon branches `step-10` (live) and `step-10-dev`, own Hyperdrive configs (caching off).
- Demo company seeded with `npm run seed:live` (20 customers, 13 products, 125 orders) and embedded with `npm run embed:live`.

## Client checks (live Worker, demo company)
| Check | Claude | ChatGPT |
| --- | --- | --- |
| Connector connects, tools listed | yes | yes |
| `update_company_playbook` saves the playbook (version 1) | yes (`claude-Screenshot_20261229_104342.png`) | not tried |
| "Prepare the monthly sales review" calls `get_sales_summary` (by month, product, customer) and draws the screens | yes (`claude.png`: November 2026 revenue 81,960, 9 orders, 133 units; October 117,460) | yes (`chatgpt.png`) |
| The client finds and uses the skills | **yes**: `claude.png` shows the line "Used the Monthly sales review and Company playbook skills" before the tool calls | **no**: ChatGPT said it could not find the skill or the playbook |

## Honest gaps
- The MCP extension matrix lists ChatGPT's skills support as partial, which matches what we saw: ChatGPT could not find the skills, so it relies on the tools and the server instructions. Claude web showed it using both skills in one run. I did not capture the skill approval prompt or the text Claude read, so what the skill changed in its answer is not shown.
- No second-company live test, and no live check that a member is refused by `update_company_playbook` (covered only by tests).
- The Python study twin for this step is not written yet (`python/` is git-ignored and not submitted).
