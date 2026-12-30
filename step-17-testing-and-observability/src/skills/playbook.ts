// The company's playbook: three short texts an admin writes, stored in Neon behind row-level
// security. Like src/company.ts, every function takes the tenant context FIRST and the company is
// always ctx.orgId. Nothing here reads a company id from tool input.
import { z } from "zod";
import { forTenant } from "../db";
import type { TenantContext } from "../tenant";

// Short on purpose: this text ends up inside the model's context. The database CHECKs repeat
// the same limit (db/migrations/0011), so a second guard holds even if this one is changed.
export const FIELD_MAX = 600;

// Plain text only: no control characters (they can hide text from a human reader), and
// tabs, newlines and the usual punctuation are fine.
const NO_CONTROL = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/;
const field = z.string().trim().max(FIELD_MAX).regex(NO_CONTROL, "Use plain text only.");

export const PlaybookPatchSchema = z
  .object({ sales_targets: field.optional(), product_terms: field.optional(), sign_off_steps: field.optional() })
  .strict()
  .refine((p) => Object.values(p).some((v) => v !== undefined), { message: "Send at least one of the three texts." });
export type PlaybookPatch = z.infer<typeof PlaybookPatchSchema>;

export type Playbook = { sales_targets: string; product_terms: string; sign_off_steps: string; version: number };

// What a company has until an admin writes something.
export const EMPTY_PLAYBOOK: Playbook = { sales_targets: "", product_terms: "", sign_off_steps: "", version: 0 };

const READ_SQL = "SELECT sales_targets, product_terms, sign_off_steps, version FROM company_playbook WHERE org_id = $1";

export async function getPlaybook(ctx: TenantContext): Promise<Playbook> {
  const rows = await forTenant(ctx, (q) => q(READ_SQL, [ctx.orgId]));
  const row = rows[0];
  if (!row) return EMPTY_PLAYBOOK;
  return {
    sales_targets: String(row.sales_targets),
    product_terms: String(row.product_terms),
    sign_off_steps: String(row.sign_off_steps),
    version: Number(row.version),
  };
}

// The caller must already have been checked as admin (the tool does that first).
// Texts that are not in the patch keep their old value (COALESCE). Every save adds 1 to version.
export async function updatePlaybook(ctx: TenantContext, patch: PlaybookPatch): Promise<Playbook> {
  const rows = await forTenant(ctx, (q) =>
    q(
      `INSERT INTO company_playbook (org_id, sales_targets, product_terms, sign_off_steps, version, updated_by, updated_at)
       VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), COALESCE($4, ''), 1, $5, now())
       ON CONFLICT (org_id) DO UPDATE SET
         sales_targets  = COALESCE($2, company_playbook.sales_targets),
         product_terms  = COALESCE($3, company_playbook.product_terms),
         sign_off_steps = COALESCE($4, company_playbook.sign_off_steps),
         version = company_playbook.version + 1, updated_by = $5, updated_at = now()
       RETURNING sales_targets, product_terms, sign_off_steps, version`,
      [ctx.orgId, patch.sales_targets ?? null, patch.product_terms ?? null, patch.sign_off_steps ?? null, ctx.userId],
    ),
  );
  const row = rows[0]!;
  return {
    sales_targets: String(row.sales_targets),
    product_terms: String(row.product_terms),
    sign_off_steps: String(row.sign_off_steps),
    version: Number(row.version),
  };
}
