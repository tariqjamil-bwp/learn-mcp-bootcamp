// A read-only token for the evals that run in CI before a production release. No browser, no human:
//   EVAL_SERVER=<staging address> EVAL_USER_EMAIL=... EVAL_USER_PASSWORD=... node evals/ci-token.ts [--sign-up]
// The eval user is an ordinary account on STAGING only (never production). `--sign-up` creates it the first time.
// The token goes to .dev.vars.evals (git-ignored), where `npm run evals` already looks. It is never printed.
import { writeFileSync } from "node:fs";
import { getToken, signIn, signUp } from "./headless.ts";
import { SERVER, tokenProblem } from "./server.ts";

const email = process.env.EVAL_USER_EMAIL;
const password = process.env.EVAL_USER_PASSWORD;
if (!email || !password) { console.error("EVAL_USER_EMAIL and EVAL_USER_PASSWORD are needed."); process.exit(2); }
// Evals send prompts such as "remove this person". They belong on staging. Production only gets the gate's verdict from staging.
if (!process.env.EVAL_ALLOW_PRODUCTION && !SERVER.includes("-staging")) { console.error(`Refusing: ${SERVER} is not a staging address. Set EVAL_SERVER.`); process.exit(2); }

try {
  const person = process.argv.includes("--sign-up") ? await signUp(SERVER, "CI evals", email, password) : await signIn(SERVER, email, password);
  const token = await getToken(SERVER, person, "stockroom-evals", "http://127.0.0.1:8976/callback", "openid sales:read");
  const problem = tokenProblem(token);
  if (problem) throw new Error(problem);
  writeFileSync(".dev.vars.evals", `# Read-only token for npm run evals. Git-ignored. Expires after about an hour.\nEVAL_MCP_TOKEN=${token}\n`, { mode: 0o600 });
  console.log(`Read-only token for ${SERVER} saved in .dev.vars.evals.`);
} catch (error) {
  console.error(`Could not get a token: ${(error as Error).message}`);
  process.exit(1);
}
