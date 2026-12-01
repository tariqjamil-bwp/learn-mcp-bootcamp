// Who is calling? One small module answers that for every MCP request.
//
// - userId and orgId (the company) come from the verified access token.
// - The role is NOT trusted from the token: it is read from the member table in D1 on
//   every request, so removing or demoting someone takes effect on their next call.
// - Tools never take a company or user id as input; they ask `currentIdentity()`.
import { AsyncLocalStorage } from "node:async_hooks";

// The company id travels in the token under this namespaced claim (set in auth.ts).
export const ORG_CLAIM = "https://stockroom/org";

export type Role = "admin" | "member";
export type Identity = { userId: string; orgId: string; role: Role };

// AsyncLocalStorage keeps one Identity per request, so the tool handlers (which sit
// deep inside the MCP library) can read it without it being passed as an argument.
const store = new AsyncLocalStorage<Identity>();

export function runAs<T>(identity: Identity, fn: () => T): T {
  return store.run(identity, fn);
}

export function currentIdentity(): Identity {
  const identity = store.getStore();
  if (!identity) throw new Error("No signed-in identity for this request.");
  return identity;
}

// Reads the caller's role in that company from D1. Returns null if they are not a member.
// Better Auth may store several roles as "admin,member"; "owner" counts as admin.
export async function lookupRole(db: D1Database, userId: string, orgId: string): Promise<Role | null> {
  const row = await db
    .prepare('SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?')
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  const roles = row.role.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

// Turns verified token claims into an Identity, or a 403 Response if the user is not
// (or no longer) a member of the company named in the token.
export async function resolveIdentity(
  db: D1Database,
  claims: Record<string, unknown>,
): Promise<{ identity: Identity } | { response: Response }> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : undefined;
  const forbidden = (why: string) => ({
    response: Response.json({ jsonrpc: "2.0", error: { code: -32000, message: `Forbidden: ${why}` }, id: null }, { status: 403 }),
  });
  if (!userId || !orgId) return forbidden("the token has no company. Reconnect to sign in again.");
  const role = await lookupRole(db, userId, orgId);
  if (!role) return forbidden("you are not a member of this company.");
  return { identity: { userId, orgId, role } };
}
