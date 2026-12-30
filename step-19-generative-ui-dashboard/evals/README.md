# Evals

Does an assistant pick the right Stockroom tool when a person asks in normal words?

- `tool-choice.json`: 30 prompts (18 from a sales manager, 12 from staff) with the expected tool, arguments and screen. Two need no tool at all.
- `run.ts`: sends each prompt to the Claude API with the live server attached, and writes `results/automated-<model>.md`.
- `grade.ts`: marks one answer. No network, tested in `tests/integration/evals.test.ts`.
- `manual-results.md`: the same prompts typed into real apps.
- `retrieval.json`, `baseline.json`: the search check from step 08.

## How it is marked

**Pass** means: an expected tool was called with the expected arguments, and no tool that changes data was called unless it was expected. An extra read is allowed. If an answer was cut off or the API failed, it counts as "could not be judged", not as a fail.

The API cannot draw a screen. The "Screen" column is the one that the chosen tool opens according to the live server. Whether it really appears is checked in the manual pass.

## Why it cannot change anything

Some prompts say "remove this person". The eval's token only has `sales:read`, so the server refuses every write. Claude's choice is measured and nothing happens. `run.ts` refuses to start with a stronger token.

## Running it

1. Once: register the eval script as a read-only client. This adds two rows to the sign-in database (D1), which steps 13 to 17 share.
   `npx wrangler d1 execute learn-mcp-step-13-auth --remote --file evals/eval-client.sql`
2. `npm run evals:token`, open the link, sign in, press Allow. The token goes to `.dev.vars.evals` (git-ignored) and lasts about an hour.
3. Put `ANTHROPIC_API_KEY` in `.dev.vars` (git-ignored).
4. `npm run evals -- --dry-run` is free. `npm run evals -- --only latest-orders` costs a little and shows the price. Then `npm run evals`.

Step 18 additions:

- `EVAL_SERVER=<address>` points the evals at another server. The release pipeline runs them against STAGING, never production.
- `npm run evals:ci-token` gets the read-only token without a browser, for a CI run. It needs `EVAL_USER_EMAIL` and `EVAL_USER_PASSWORD` of an account on staging, and refuses an address that is not a staging one.
- `npm run evals -- --gate` marks the run by `gate.json` (90% of the 30 must pass; baseline 100%) and exits 1 if it fell below. That is what blocks a production release.
- `npm run register:evals:staging` / `register:evals:production` adds the OAuth client rows (`eval-client.sql`, and on staging also `live-client.sql`) to that environment's sign-in database.

To test another model: `npm run evals -- --model claude-haiku-5-5`.
