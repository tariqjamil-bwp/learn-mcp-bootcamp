// Skills over MCP (extension io.modelcontextprotocol/skills): `skills/list`, `skills/get`, and the
// skill files, served through `resources/read`. The SDK's SkillsExtension handles the protocol;
// this file only says WHICH skills exist and WHAT their text is, for the caller.
//
// Two skills:
//   - monthly-sales-review: the same for everyone, no company data.
//   - company-playbook:     built for the signed-in company only.
//
// Tenant rule: the company is read from currentTenant() (set from the verified token), never from
// the URI or any parameter. Asking for "skill://company-playbook/SKILL.md" always means MY
// company's playbook, so there is no URI that names another company's.
//
// Caching: every list, get and read is `cacheScope: "private", ttlMs: 0`, so no shared cache
// can hand one company's skill to another.
import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { currentTenant } from "../tenant";
import { COMPANY_PLAYBOOK_PATH, renderCompanyPlaybook } from "./company-playbook";
import { MONTHLY_SALES_REVIEW_PATH, MONTHLY_SALES_REVIEW_SKILL } from "./monthly-sales-review";
import { getPlaybook } from "./playbook";

export const SHARED_SKILL_URI = `skill://${MONTHLY_SALES_REVIEW_PATH}/SKILL.md`;
export const PLAYBOOK_SKILL_URI = `skill://${COMPANY_PLAYBOOK_PATH}/SKILL.md`;

// Builds the entry (frontmatter, sha-256 digest, size) from the exact text we will serve.
const sharedEntry = () => skillEntry(MONTHLY_SALES_REVIEW_PATH, { "SKILL.md": MONTHLY_SALES_REVIEW_SKILL });
async function playbookText(): Promise<string> {
  return renderCompanyPlaybook(await getPlaybook(currentTenant()));
}
async function playbookEntry(): Promise<Skill> {
  return skillEntry(COMPANY_PLAYBOOK_PATH, { "SKILL.md": await playbookText() });
}

const source: SkillSource = {
  async list() {
    return { skills: [await sharedEntry(), await playbookEntry()] };
  },
  // Direct lookup works for any skill we serve, listed or not. Anything else is "unknown skill".
  async get(uri) {
    if (uri === SHARED_SKILL_URI) return sharedEntry();
    if (uri === PLAYBOOK_SKILL_URI) return playbookEntry();
    return undefined;
  },
  async read(uri) {
    if (uri === SHARED_SKILL_URI) return { text: MONTHLY_SALES_REVIEW_SKILL, mimeType: "text/markdown" };
    if (uri === PLAYBOOK_SKILL_URI) return { text: await playbookText(), mimeType: "text/markdown" };
    return undefined;
  },
};

// One instance for the whole Worker; mcp.ts attaches it to each per-request server.
export const skillsExtension = new SkillsExtension({
  source,
  cacheHint: { ttlMs: 0, cacheScope: "private" },
  strict: true,
});
