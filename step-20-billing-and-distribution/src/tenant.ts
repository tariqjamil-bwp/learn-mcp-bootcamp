// The tenant context: who is calling, for which company, with what role, on which tier.
//
// Built ONCE per request in index.ts and read by every tool through currentTenant().
// - orgId and userId come from the verified access token. No tool takes them as input.
// - role and tier are read from D1 on EVERY request, never from the token, so removing or
//   demoting a member, or moving a company to another tier, takes effect on the next call.
import { AsyncLocalStorage } from "node:async_hooks";
import type { PlanId } from "./billing";
import type { Routing } from "./db";

// The company id travels in the token under this namespaced claim (set in src/auth.ts).
export const ORG_CLAIM = "https://stockroom/org";

export type Role = "admin" | "member";
export type Tier = "shared" | "dedicated";

// readonly = the context is a fixed fact about this request; no handler can change it.
export type TenantContext = Readonly<{
  orgId: string;
  userId: string;
  role: Role;
  tier: Tier;
  // Set only for a dedicated company: the name of its Hyperdrive binding (see the router).
  dbBinding: string | null;
  // Step 16: what the client was allowed to do, from the verified token's `scope` claim (see guard.ts).
  // Only set on the /mcp path; background jobs re-check the person, not a token, so they have none.
  scopes?: readonly string[];
  // Step 20: the company's plan, read from D1 on this request (src/index.ts), never from the token. Missing = free.
  plan?: PlanId;
}>;

// One TenantContext per request. AsyncLocalStorage is like a Python contextvar: the tool
// handlers sit deep inside the MCP library, so they read it instead of receiving it.
const store = new AsyncLocalStorage<TenantContext>();

export function runAs<T>(ctx: TenantContext, fn: () => T): T {
  return store.run(ctx, fn);
}

export function currentTenant(): TenantContext {
  const ctx = store.getStore();
  if (!ctx) throw new Error("No tenant context for this request.");
  return ctx;
}

// Better Auth may store several roles as "admin,member"; "owner" counts as admin.
function toRole(stored: string): Role {
  const roles = stored.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

function forbidden(why: string): { response: Response } {
  return {
    response: Response.json({ jsonrpc: "2.0", error: { code: -32000, message: `Forbidden: ${why}` }, id: null }, { status: 403 }),
  };
}

// Turns verified token claims into a TenantContext, or a 403 Response.
// Fails closed: not a member, or a tenant row we can't understand, means no access.
export async function resolveTenant(
  db: D1Database,
  claims: Record<string, unknown>,
): Promise<{ ctx: TenantContext } | { response: Response }> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : undefined;
  if (!userId || !orgId) return forbidden("the token has no company. Reconnect to sign in again.");

  // Two reads in one round trip: the membership row and the tenant row.
  const [memberResult, tenantResult] = await db.batch([
    db.prepare('SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(userId, orgId),
    db.prepare('SELECT "tier", "db_binding" FROM "tenant" WHERE "org_id" = ?').bind(orgId),
  ]);

  const member = memberResult.results[0] as { role: string } | undefined;
  if (!member) return forbidden("you are not a member of this company.");

  const row = tenantResult.results[0] as { tier: string; db_binding: string | null } | undefined;
  // No row means a normal company on the shared tables.
  const tier = row?.tier ?? "shared";
  if (tier !== "shared" && tier !== "dedicated") return forbidden("this company's setup is invalid. Contact support.");
  const dbBinding = row?.db_binding ?? null;
  if (tier === "dedicated" && !dbBinding) return forbidden("this company's setup is invalid. Contact support.");

  const scope = typeof claims.scope === "string" ? claims.scope.split(/\s+/).filter(Boolean).slice(0, 50) : [];
  return { ctx: { orgId, userId, role: toRole(member.role), tier, dbBinding: tier === "dedicated" ? dbBinding : null, scopes: scope } };
}

// Which database a company uses, from D1 (never from the message). null = the tenant row is unusable.
export async function routingFor(db: D1Database, orgId: string): Promise<Routing | null> {
  const row = await db.prepare('SELECT "tier", "db_binding" FROM "tenant" WHERE "org_id" = ?').bind(orgId).first<{ tier: string; db_binding: string | null }>();
  const tier = row?.tier ?? "shared";
  if (tier === "shared") return { orgId, tier: "shared", dbBinding: null };
  if (tier === "dedicated" && row?.db_binding) return { orgId, tier: "dedicated", dbBinding: row.db_binding };
  return null;
}

