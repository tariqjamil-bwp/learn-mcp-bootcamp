# Test plan

Three kinds of check. Each one catches something the others cannot.

| Kind | What it is | Catches | Cannot catch |
| --- | --- | --- | --- |
| Unit test | One function, called directly, with fakes around it | Wrong rules and edge cases: a bad CSV row, an expired confirmation, a wrong role | Parts that work alone but not together: a missing header, a scope that is never checked |
| Integration test | A signed-in user calls the running Worker over `/mcp` | Broken wiring: OAuth, routing, token checks, scopes, one user seeing another's data | Whether a model understands our tool descriptions |
| Eval | A real prompt goes to Claude with the live server attached | Unclear or overlapping descriptions: the wrong tool, wrong arguments, a tool nobody needed | Bugs. A tool can be chosen perfectly and still return a wrong number |

Tests give the same answer every time and are free, so they run on every push. Evals ask a model, so they cost money and can vary. They run by hand before a release or after a description changes.

## What is covered

| Part | Unit tests | Integration tests |
| --- | --- | --- |
| 28 tools | `test/tools.test.ts`, `questions.test.ts`, `matrix.test.ts` (real Postgres rules) | `tests/integration/two-users.test.ts` |
| Resources: 4 screens, 2 skills | `test/widgets.test.ts`, `skills.test.ts` | listed over MCP in `two-users.test.ts` |
| Prompts | None: this server registers no MCP prompts | |
| Durable Object (draft order, limits) | `test/draft.test.ts` | the draft of one user is invisible to the other |
| Queue consumer (imports) | `test/imports.test.ts`, `csv.test.ts` | |
| Workflow (reports) | `test/reports.test.ts` | |
| Tasks | `test/tasks.test.ts` | |
| Events | `test/events.test.ts` | |
| Search | `test/search.test.ts`, `embed.test.ts`, `npm run eval:retrieval` | |
| Auth: tokens, audience, scopes | `test/audience.test.ts`, `security.test.ts`, `hardening.test.ts` | sign-up, consent, code, token, `/mcp` |
| Per-company isolation | `tests/tenancy/`, `test/matrix.test.ts` | `two-users.test.ts` |
| Logs and spans | `test/spans.test.ts` | `tests/integration/logs.test.ts` |
| The eval set and its marker | | `tests/integration/evals.test.ts` |

## The two test users

Ana and Zed sign up, press Allow and get a token each, exactly as Claude does. Then the tests show that:

- the same `list_orders` call returns Ana's order to Ana and Zed's to Zed, and only that company's data is ever opened;
- Zed's draft order, member list and settings never contain Ana's;
- sending Ana's company id along with Zed's token changes nothing;
- when Zed is removed from a company, his unexpired token stops working at once.

**What is not real there:** Neon. Postgres cannot start inside the Workers runtime, so `src/db.ts` is replaced by a small fake that records which company was opened. The database's own rule (row-level security) is tested on a real Postgres engine, PGlite, in `test/matrix.test.ts` and `tests/tenancy/data.test.ts`. The two halves together cover the path; the live check after a deploy covers the join.

## Known gaps

- Hyperdrive, Workers AI and real queue delivery only run after a deploy. They are checked by hand.
- The evals do not cover `describe_schema`, `clear_draft`, `submit_draft`, `view_draft`, `list_my_companies`, `list_recent_events` and `update_company_playbook`.
- Screens are tested as built files. How a client draws them is part of the manual pass.

## Commands

| Command | What it does |
| --- | --- |
| `npm test` | every test |
| `npm run test:tenancy` | only the "can one company see another" tests |
| `npm run eval:retrieval` | search quality |
| `npm run evals` | the 30 prompts against the Claude API, see [evals/README.md](evals/README.md) |

CI runs the first three on every push. Step 18 moved the pipeline to `.github/workflows/step-18.yml` (source: `ci/step-18.yml`) and added three checks around the release:

| Check | What it is | Where |
| --- | --- | --- |
| `test/release.test.ts` | staging and production share no Worker, address, D1, KV, Hyperdrive, Workflow or queue | every push |
| `npm run live:isolation` | two real accounts on STAGING: members, settings and a smuggled company id stay separate; a staging token and account are useless on production | after each staging deploy |
| `npm run evals -- --gate` | the 30 prompts against staging; under 90% blocks the release | after each staging deploy |

The manual cross-client checklist is [TEST-PLAN.md](TEST-PLAN.md).
