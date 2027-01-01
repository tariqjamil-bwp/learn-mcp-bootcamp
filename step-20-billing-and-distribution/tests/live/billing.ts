// LIVE billing check against the deployed step 20 Worker: the plan limit and the tenant split, with real MCP calls.
//   LIVE_BASE_URL=https://learn-mcp-step-20.<your>.workers.dev node tests/live/billing.ts
// What it does (it CREATES two new test accounts, each with its own company, on the address you give it):
//   1. Ana spends her whole Free month (100 uses) on a read tool, and the 101st call is refused with "Plan limit reached".
//   2. Ana can still look at her plan at the limit (get_my_plan is never counted) and it says 0 left.
//   3. Zed, a different company, still has all 100 uses and his tools still work: Ana's spending never touched him.
//   4. Zed sends Ana's company id in the arguments: it changes nothing.
// It changes no plan and talks to no Stripe. Nothing here is paid for. It uses the read-only client `stockroom-evals`,
// which must be registered for THIS Worker first (npm run register:evals:production).
import { randomBytes } from "node:crypto";
import { callTool, getToken, signUp } from "../../evals/headless.ts";

const SERVER = (process.env.LIVE_BASE_URL ?? "").replace(/\/$/, "");
if (!SERVER.includes("learn-mcp-step-20")) { console.error("LIVE_BASE_URL must be the step 20 address (it creates test accounts)."); process.exit(2); }

const CLIENT = "stockroom-evals";
const REDIRECT = "http://127.0.0.1:8976/callback";
const SCOPE = "openid sales:read";
const run = randomBytes(4).toString("hex");
const password = `Live-${randomBytes(12).toString("base64url")}`;

let failed = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failed++; };
const text = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join(" ");

async function person(name: string) {
  const email = `live-billing-${run}-${name.toLowerCase()}@example.com`;
  const who = await signUp(SERVER, name, email, password);
  return { name, email, token: await getToken(SERVER, who, CLIENT, REDIRECT, SCOPE) };
}

const plan = async (p: { token: string }) => (await callTool(SERVER, p.token, "get_my_plan")).structuredContent as { plan: string; used: number; remaining: number; monthlyLimit: number };

const ana = await person("Ana");
const zed = await person("Zed");

const start = await plan(ana);
check(start.plan === "free" && start.used === 0 && start.monthlyLimit === 100, `Ana starts on Free with 0 of 100 used (got ${start.plan}, ${start.used}/${start.monthlyLimit})`);

// 1. Spend the month. get_company_settings is an ordinary read tool that costs 1.
let refusedAt = 0;
for (let i = 1; i <= 101; i++) {
  const r = await callTool(SERVER, ana.token, "get_company_settings");
  if (r.isError) { refusedAt = i; check(/Plan limit reached/i.test(text(r)), `call ${i} was refused with "Plan limit reached"`); break; }
}
check(refusedAt === 101, `the first 100 calls worked and the 101st was refused (refused at call ${refusedAt || "none"})`);

// 2. At the limit she can still see her plan.
const atLimit = await plan(ana);
check(atLimit.used === 100 && atLimit.remaining === 0, `Ana's plan card still works at the limit and says 100 used, 0 left (got ${atLimit.used} used, ${atLimit.remaining} left)`);

// 3. Zed is untouched.
const zedPlan = await plan(zed);
check(zedPlan.used === 0 && zedPlan.remaining === 100, `Zed still has 0 of 100 used (got ${zedPlan.used} used, ${zedPlan.remaining} left)`);
const zedCall = await callTool(SERVER, zed.token, "get_company_settings");
check(zedCall.isError !== true, "Zed's own tool call still works while Ana is blocked");

// 4. Zed names Ana's company. Tools take no company id, so it must change nothing.
const anaCompanies = (await callTool(SERVER, ana.token, "list_my_companies")).structuredContent?.companies as { id: string; current: boolean }[] | undefined;
const anaOrg = anaCompanies?.find((c) => c.current)?.id;
if (anaOrg) {
  await callTool(SERVER, zed.token, "get_company_settings", { org_id: anaOrg, orgId: anaOrg }).catch(() => undefined);
  const after = await plan(ana);
  const zedAfter = await plan(zed);
  check(after.used === 100, "Zed sending Ana's company id did not change Ana's usage");
  check(zedAfter.used >= 1 && zedAfter.used <= 3, `the calls Zed made were counted against Zed's own company (used ${zedAfter.used})`);
} else {
  check(false, "could not read Ana's company id from list_my_companies");
}

console.log(failed === 0 ? "\nAll live billing checks passed." : `\n${failed} live billing check(s) FAILED.`);
process.exit(failed === 0 ? 0 : 1);
