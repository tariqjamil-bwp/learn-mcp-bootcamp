// Registers the OAuth clients that the release pipeline needs, in ONE environment's sign-in database (D1).
//   node scripts/eval-client.mjs staging       stockroom-evals (read only) + stockroom-live-test (all scopes)
//   node scripts/eval-client.mjs production    stockroom-evals (read only) only. The live-test client never goes to production.
// It fills in the server address, writes the SQL to .wrangler/ and runs it with `wrangler d1 execute --remote`.
// Run it after the Worker has answered one request (the server registers itself on its first request).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const environment = process.argv[2];
const ADDRESS = {
  staging: "https://learn-mcp-step-18-staging.tj-yazman.workers.dev",
  production: "https://learn-mcp-step-20.tj-yazman.workers.dev",
};
if (!ADDRESS[environment]) {
  console.error("Usage: node scripts/eval-client.mjs staging|production");
  process.exit(1);
}
const files = environment === "staging" ? ["evals/eval-client.sql", "evals/live-client.sql"] : ["evals/eval-client.sql"];
mkdirSync(".wrangler", { recursive: true });
for (const file of files) {
  const sql = readFileSync(file, "utf8").replaceAll("__BASE_URL__", ADDRESS[environment]);
  const out = `.wrangler/${environment}-${file.split("/").pop()}`;
  writeFileSync(out, sql);
  const args = ["wrangler", "d1", "execute", "DB", "--remote", ...(environment === "staging" ? ["--env", "staging"] : []), "--file", out];
  console.log(`\n> npx ${args.join(" ")}`);
  execFileSync("npx", args, { stdio: "inherit" });
}
console.log(`\nRegistered in ${environment}: ${files.join(", ")}`);
