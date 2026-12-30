https://learn-mcp-step-18.tj-yazman.workers.dev/mcp

# Step 18: Deploying and testing on claude.ai, Claude Desktop and ChatGPT

Worker `learn-mcp-step-18` (production) and `learn-mcp-step-18-staging`, built on step 17. How a release works: [RELEASE.md](RELEASE.md). The manual test plan: [TEST-PLAN.md](TEST-PLAN.md). What changed for customers: [CHANGELOG.md](CHANGELOG.md).

> Status: the results below are from the live run on 30–31 December 2026. Anything not run says "not done" and why.

## What I added

- **Three environments from one code base.** Dev (`npm run dev`), staging (`--env staging`) and production (the top level of `wrangler.jsonc`). Each deployed environment has its own Worker, sign-in database (D1), Neon branch, Hyperdrive, KV namespace, four queues, Workflow and secrets. `test/release.test.ts` fails if any stateful resource is shared between staging and production.
- **`GET /healthz`**: says which environment answered and which version of the code. No sign-in and no company data. CI uses it to check a deploy went to the right place.
- **A release pipeline** (`ci/step-18.yml`, copied to `.github/workflows/`): tests on every push; on `main` it deploys staging, runs a live tenant-isolation check and the 30 Claude evals as a gate (under 90% blocks), and deploys production only after I press Approve.
- **Live tenant-isolation check on staging** (`npm run live:isolation`): two new accounts, each with their own company. It proves members and settings stay separate, that sending the other company's id changes nothing, and that a staging token and a staging account do not work on production.
- **Release checklist, versioning, gradual rollout and rollback** in RELEASE.md, and a **cross-client test plan** of 28 tools, 4 screens and 4 safety rows in TEST-PLAN.md.

## Decisions

- **Production is the top level of the config; staging is `env.staging`.** The Worker therefore keeps the name `learn-mcp-step-18`. The cost: a plain `wrangler deploy` goes to production, so `npm run deploy` no longer exists, and only `deploy:staging` and `deploy:production` do.
- **Production reuses step 13's D1** (the Free plan had no free slot); **staging has its own.** Production's `BETTER_AUTH_SECRET` therefore stays the value steps 13 to 17 use, and staging has a new one. A staging token can never be valid on production. The shared secret is a known weakness.
- **No dedicated (enterprise) database binding in step 18.** The old one pointed at step 10's database. Two environments must not share a database.
- **The evals run against staging, never production.** They send prompts like "remove this person". The token is read-only anyway, but production is not a test bench.
- **Gradual rollout is by hand, not in CI.** A Durable Object is reset when it moves to a new version, and a release that changes a Durable Object class cannot be rolled out gradually at all. CI deploys at 100% after the approval; RELEASE.md has the 10% / 50% / 100% commands for a risky change.
- **No custom domain.** There is no domain on this Cloudflare account. RELEASE.md says what to change when there is one (tokens are bound to the address).

## Results

| Check | Result |
| --- | --- |
| `npm test` | 618 tests pass (601 from step 17, 17 new) |
| `npm run typecheck` | clean |
| Python twin (`python/release_gate.py`) | 34 tests pass (local study copy, git-ignored) |
| CI run on GitHub | Not done. `ci/step-18.yml` is not yet copied to `.github/workflows/` and the GitHub secrets are not set. The same checks were run by hand. |
| Staging deploy + `/healthz` | Deployed by hand. `/healthz` answered 200 with `environment: staging`; `/mcp` without a token answered 401. |
| `npm run live:isolation` on staging | 8 of 8 passed (list below) |
| Evals against staging with the gate | 30 of 30 passed, gate passed (minimum 90%), about $0.69 |
| Manual pass, Claude | Partial. On production: T4 (sales chart draws) ok. On staging: T10 (list my companies) and T5 (order form draws) ok. Other rows not done. |
| Manual pass, ChatGPT | Partial, on production: T10 and T4 (sales chart draws) ok. Other rows not done. |
| Practice rollback on staging | A `d6be3e4a`, B `24c747f3` (the same code redeployed). Rolling back to A took 8 seconds; `/healthz` showed A and `/mcp` still answered 401. |
| Production deploy | Done by hand with `npm run deploy:production`, not through the CI approval. `/healthz` answers `environment: production`. |

Isolation checks that passed:

- PASS Ana's member list has Ana and not Zed
- PASS Zed's member list has Zed and not Ana
- PASS Ana (admin of her own company) saved a sales threshold
- PASS Ana reads her threshold back
- PASS Zed's settings do not contain Ana's threshold
- PASS Zed sending Ana's company id still never sees her threshold
- PASS a staging token is refused by production (401)
- PASS a staging account cannot sign in to production

## What the cross-client pass found

The pass was partial, so this is not a full comparison. The two rows run in both (list my companies, sales chart) gave the same result, and both apps showed the same figures from production.

- **The chart did not load in one kind of Claude session** (a desktop app session with a command box, not an ordinary chat). Claude reported the widget was not loading and showed its own table or image instead. The same question in an ordinary chat drew the app's chart. The tool's text result still worked.

- **ChatGPT could not finish connecting to staging** (503 at the Allow step, Cloudflare error 1102). Sign-in requests used 19–85 ms of CPU against the Free plan's 10 ms. Claude connected to staging. Not fixed.
- **ChatGPT could not finish connecting to production at first** (500 at the token step, "Failed to decrypt private key"). The cause was my setup, not ChatGPT: production had a different `BETTER_AUTH_SECRET` from the one that sealed the shared signing key. Fixed by setting the step 13 value.

## Known limits

- Production and the sign-in database are shared with steps 13 to 17, and so is one secret.
- On the Free plan, sign-in can exceed the CPU limit and fail with error 1102. It happened every time on staging's consent step. A paid Workers plan is the fix before real customers.
- No custom domain, so that part of the README is not met.
- The evals can differ from run to run, so the gate allows 3 misses in 30.
- The live isolation check creates two accounts in staging on every run. They are never deleted (staging holds test data only).
- Screens are checked by hand: the evals cannot see whether a client draws them.
- Cloudflare's Metrics tab showed "No data" in step 17; the Observability tab works.

## Resources

New: Neon branches `step-18` and `step-18-staging` (project stockroom-step-15), Hyperdrives `learn-mcp-step-18` and `learn-mcp-step-18-staging`, D1 `learn-mcp-step-18-staging-auth`, two KV namespaces, eight queues (four per environment), two Workflows. Reused: D1 `learn-mcp-step-13-auth` (production). Freed to make room: D1 `learn-mcp-step-04-auth` and Hyperdrives `learn-mcp-step-09` and `learn-mcp-step-10` were deleted, so the live Workers of steps 4, 9 and 10 no longer work.

## Screenshots

- `chatgpt.png`: ChatGPT drawing the sales chart from the **production** server.
- `claude.png`: Claude drawing the sales chart from the **production** server.

Both are cropped to the conversation.

## Project defence

Not recorded yet. Notes on what to show: [DEFENCE.md](DEFENCE.md).
