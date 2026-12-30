// Which company does a new connection speak for? The person picks it when they connect.
// Three small questions, kept out of auth.ts so they can be tested on their own:
//   1. Must we ask? (only if they belong to more than one company)
//   2. Which company did they pick?  (the session's active company)
//   3. Which company goes into the token? (the pick, but only if they are really a member)
// A token speaks for ONE company for its whole life, so switching means connecting again.

// 1. The sign-in flow calls this before consent. `true` sends the person to /select-company.
export async function mustChooseCompany(db: D1Database, userId: string, isContinuation: boolean): Promise<boolean> {
  // Coming back from the chooser page: the pick is the session's active company (set by Better
  // Auth, which only accepts companies the user belongs to), so let the flow go on.
  if (isContinuation) return false;
  const row = await db.prepare('SELECT count(*) AS n FROM "member" WHERE "userId" = ?').bind(userId).first<{ n: number }>();
  return (row?.n ?? 0) > 1;
}

// 2. Stored with the consent, and handed back when the token is made.
export function pickedCompany(session: Record<string, unknown>): string | undefined {
  return typeof session.activeOrganizationId === "string" && session.activeOrganizationId ? session.activeOrganizationId : undefined;
}

// 3. The company for the token. A pick is used only if the user is a member of it right now;
// otherwise (no pick, a stale pick, a removed member) it falls back to their oldest company.
export async function companyForToken(db: D1Database, userId: string, picked?: string): Promise<string | undefined> {
  if (picked) {
    const ok = await db.prepare('SELECT 1 AS x FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(userId, picked).first();
    if (ok) return picked;
  }
  const row = await db.prepare('SELECT "organizationId" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" LIMIT 1').bind(userId).first<{ organizationId: string }>();
  return row?.organizationId;
}
