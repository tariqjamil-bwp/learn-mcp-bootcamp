// What the company tools do. mcp.ts only registers them; the work is here.
// Every function takes the tenant context (tenant.ts) as its FIRST argument, and nothing
// here reads a company id from tool input: the company is always ctx.orgId.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth } from "./auth";
import { forTenant } from "./db";
import { type Role, type TenantContext } from "./tenant";
import { tenantKey } from "./tenant-names";

// ---- settings -----------------------------------------------------------------------
// Stored in Neon (behind row-level security) and cached in Workers KV. KV is a small,
// stale-tolerant cache: the Neon row is the truth, and an update deletes the cache entry.

export const SettingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold: z.number().min(0),
});
export type Settings = z.infer<typeof SettingsSchema>;
export type SettingsPatch = Partial<Settings>;

// What a company has until an admin changes something.
export const DEFAULT_SETTINGS: Settings = { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 0 };

const CACHE_SECONDS = 300;
const settingsKey = (ctx: TenantContext) => tenantKey(ctx, "settings");

export async function getSettings(ctx: TenantContext): Promise<Settings> {
  const key = settingsKey(ctx);
  const cached = await env.SETTINGS_KV.get(key, "json");
  // A cache entry that doesn't match the shape (an old format, a bad write) is ignored, never trusted.
  const parsed = SettingsSchema.safeParse(cached);
  if (parsed.success) return parsed.data;

  const rows = await forTenant(ctx, (q) =>
    q("SELECT currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold FROM company_settings WHERE org_id = $1", [ctx.orgId]),
  );
  const settings = SettingsSchema.parse(rows[0] ?? DEFAULT_SETTINGS);
  await env.SETTINGS_KV.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return settings;
}

// The caller must already have been checked as admin (the tool does that first).
export async function updateSettings(ctx: TenantContext, patch: SettingsPatch): Promise<Settings> {
  const next = SettingsSchema.parse({ ...(await readCurrent(ctx)), ...patch });
  await forTenant(ctx, (q) =>
    q(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (org_id) DO UPDATE SET currency = EXCLUDED.currency,
         fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
         sales_threshold = EXCLUDED.sales_threshold, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [ctx.orgId, next.currency, next.fiscal_year_start_month, next.sales_threshold, ctx.userId],
    ),
  );
  // Clear the cache AFTER the database changed, so the next read fetches the new values.
  await env.SETTINGS_KV.delete(settingsKey(ctx));
  return next;
}

// Reads the current values straight from Neon (not the cache), so a patch merges with the truth.
async function readCurrent(ctx: TenantContext): Promise<Settings> {
  const rows = await forTenant(ctx, (q) =>
    q("SELECT currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold FROM company_settings WHERE org_id = $1", [ctx.orgId]),
  );
  return SettingsSchema.parse(rows[0] ?? DEFAULT_SETTINGS);
}

// ---- companies and members (D1) -------------------------------------------------------

export type MyCompany = { id: string; name: string; role: string; current: boolean };

// Every company the signed-in user belongs to, found by THEIR user id (from the token).
export async function listMyCompanies(ctx: TenantContext): Promise<MyCompany[]> {
  const { results } = await env.DB.prepare(
    'SELECT o."id" AS id, o."name" AS name, m."role" AS role FROM "member" m JOIN "organization" o ON o."id" = m."organizationId" WHERE m."userId" = ? ORDER BY m."createdAt"',
  )
    .bind(ctx.userId)
    .all<{ id: string; name: string; role: string }>();
  return results.map((r) => ({ ...r, current: r.id === ctx.orgId }));
}

export type MemberResult = { ok: true; message: string } | { ok: false; problem: string };

// Adds a person who already has an account (they signed up at the server's sign-in page) to the
// CALLER's company. Uses Better Auth's organization plugin (addMember is server-only there).
export async function inviteMember(ctx: TenantContext, email: string, role: Role): Promise<MemberResult> {
  const user = await env.DB.prepare('SELECT "id" FROM "user" WHERE "email" = ?').bind(email.toLowerCase()).first<{ id: string }>();
  if (!user) return { ok: false, problem: `${email} has no account yet. Ask them to sign up through this server's sign-in page first, then invite them again.` };
  const existing = await env.DB.prepare('SELECT 1 AS x FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(user.id, ctx.orgId).first();
  if (existing) return { ok: false, problem: `${email} is already in your company.` };
  await createAuth(env).api.addMember({ body: { userId: user.id, role, organizationId: ctx.orgId } });
  return { ok: true, message: `${email} was added to your company as ${role}.` };
}

// Removes a person from the CALLER's company. Their token keeps working until it expires, but
// every request re-checks membership (tenant.ts), so their very next call is refused.
// (Better Auth's removeMember needs a browser session; MCP calls carry only a token, so the
// row is deleted directly, in the same table the plugin uses.)
export async function removeMember(ctx: TenantContext, email: string): Promise<MemberResult> {
  // The person is named by email (never by a user id), and only looked up INSIDE the caller's company.
  const target = await env.DB.prepare(
    'SELECT u."id" AS id, m."role" AS role FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE u."email" = ? AND m."organizationId" = ?',
  )
    .bind(email.toLowerCase(), ctx.orgId)
    .first<{ id: string; role: string }>();
  if (!target) return { ok: false, problem: `${email} is not in your company. Use list_company_members to see who is.` };
  if (target.id === ctx.userId) return { ok: false, problem: "You can't remove yourself. Ask another admin to do it." };
  const admins = await env.DB.prepare(
    `SELECT count(*) AS n FROM "member" WHERE "organizationId" = ? AND ("role" LIKE '%admin%' OR "role" LIKE '%owner%')`,
  )
    .bind(ctx.orgId)
    .first<{ n: number }>();
  if (/admin|owner/.test(target.role) && (admins?.n ?? 0) <= 1) return { ok: false, problem: "That is the only admin. Make someone else an admin first." };
  await env.DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(target.id, ctx.orgId).run();
  return { ok: true, message: `${email} was removed. Their next request will be refused.` };
}
