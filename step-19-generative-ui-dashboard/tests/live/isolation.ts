// LIVE tenant-isolation check, run against STAGING before every production release (CI job "staging-checks").
//   LIVE_BASE_URL=<staging address> [LIVE_PRODUCTION_URL=<production address>] node tests/live/isolation.ts
// Two new people sign up on staging (each gets their OWN company), then it proves, over real MCP calls:
//   1. each sees only their own members;
//   2. a setting Ana saves never shows up for Zed, even when Zed sends Ana's company id;
//   3. a staging token and a staging account are worthless on production (no data is shared between environments).
// The unit and integration tests (npm run test:tenancy) cover the same ideas with a fake database. This one covers the
// real join: Worker + Hyperdrive + Neon row-level security + D1, as deployed.
import { randomBytes } from "node:crypto";
import { callTool, getToken, rpc, signIn, signUp } from "../../evals/headless.ts";

const STAGING = (process.env.LIVE_BASE_URL ?? "").replace(/\/$/, "");
const PRODUCTION = (process.env.LIVE_PRODUCTION_URL ?? "").replace(/\/$/, "");
if (!STAGING.includes("-staging")) { console.error("LIVE_BASE_URL must be the STAGING address (it creates test accounts)."); process.exit(2); }

const CLIENT = "stockroom-live-test"; // registered on staging only: evals/live-client.sql
const REDIRECT = "http://127.0.0.1:8977/callback";
const SCOPE = "openid sales:read sales:write company:admin";
const run = randomBytes(4).toString("hex");
const password = `Live-${randomBytes(12).toString("base64url")}`;
const threshold = 900_000 + Math.floor(Math.random() * 99_000); // a number only Ana's company has

let failed = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failed++; };
const everything = (r: object) => JSON.stringify(r);

async function person(name: string) {
  const email = `live-${run}-${name.toLowerCase()}@example.com`;
  const who = await signUp(STAGING, name, email, password);
  return { name, email, token: await getToken(STAGING, who, CLIENT, REDIRECT, SCOPE) };
}

const ana = await person("Ana");
const zed = await person("Zed");

// 1. Members
const anaMembers = everything(await callTool(STAGING, ana.token, "list_company_members"));
const zedMembers = everything(await callTool(STAGING, zed.token, "list_company_members"));
check(anaMembers.includes(ana.email) && !anaMembers.includes(zed.email), "Ana's member list has Ana and not Zed");
check(zedMembers.includes(zed.email) && !zedMembers.includes(ana.email), "Zed's member list has Zed and not Ana");

// 2. Settings
const saved = await callTool(STAGING, ana.token, "update_company_settings", { sales_threshold: threshold });
check(saved.isError !== true, "Ana (admin of her own company) saved a sales threshold");
check(everything(await callTool(STAGING, ana.token, "get_company_settings")).includes(String(threshold)), "Ana reads her threshold back");
const zedSettings = everything(await callTool(STAGING, zed.token, "get_company_settings"));
check(!zedSettings.includes(String(threshold)), "Zed's settings do not contain Ana's threshold");
// Ana's company id, read by Ana. Zed sends it along: tools take no company id, so it must change nothing.
// The id is only in structuredContent: the text summary shows just the name and role.
const anaCompanies = (await callTool(STAGING, ana.token, "list_my_companies")).structuredContent?.companies as { id: string; current: boolean }[] | undefined;
const anaOrg = anaCompanies?.find((c) => c.current)?.id;
if (anaOrg) {
  const tried = await rpc(STAGING, zed.token, "tools/call", { name: "get_company_settings", arguments: { org_id: anaOrg, orgId: anaOrg } });
  check(!JSON.stringify(tried).includes(String(threshold)), "Zed sending Ana's company id still never sees her threshold");
} else {
  check(false, "could not read Ana's company id from list_my_companies");
}

// 3. Staging is not production
if (PRODUCTION) {
  const onProd = await rpc(PRODUCTION, ana.token, "tools/list");
  check(onProd.status === 401, `a staging token is refused by production (got ${onProd.status})`);
  let signedIn = false;
  try { await signIn(PRODUCTION, ana.email, password); signedIn = true; } catch { /* expected: this account does not exist there */ }
  check(!signedIn, "a staging account cannot sign in to production");
} else {
  console.log("SKIP  production checks (LIVE_PRODUCTION_URL not set)");
}

console.log(failed === 0 ? "\nAll live isolation checks passed." : `\n${failed} live isolation check(s) FAILED: do not release.`);
process.exit(failed === 0 ? 0 : 1);
