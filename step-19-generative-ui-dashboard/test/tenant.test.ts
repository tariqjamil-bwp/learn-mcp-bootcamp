// resolveTenant: who the caller is, which company, what role, which tier (src/tenant.ts).
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM, resolveTenant } from "../src/tenant";
import schema from "../migrations/0001_auth.sql?raw";
import tenantSchema from "../migrations/0002_tenant.sql?raw";

const now = new Date().toISOString();

beforeAll(async () => {
  // "if not exists" because other test files may already have created these tables.
  await env.DB.exec(schema.replaceAll("create table", "create table if not exists"));
  await env.DB.exec(tenantSchema);
  for (const org of ["t-shared", "t-big", "t-broken"]) {
    await env.DB.prepare('INSERT OR IGNORE INTO "organization" ("id","name","slug","createdAt") VALUES (?,?,?,?)').bind(org, org, org, now).run();
  }
  await env.DB.prepare('INSERT OR IGNORE INTO "user" ("id","name","email","emailVerified","createdAt","updatedAt") VALUES (?,?,?,?,?,?)')
    .bind("t-user", "T", "t@example.com", 1, now, now).run();
  for (const org of ["t-shared", "t-big", "t-broken"]) {
    await env.DB.prepare('INSERT OR IGNORE INTO "member" ("id","organizationId","userId","role","createdAt") VALUES (?,?,?,?,?)')
      .bind(`m-${org}`, org, "t-user", "member", now).run();
  }
  await env.DB.prepare('INSERT OR REPLACE INTO "tenant" ("org_id","tier","db_binding") VALUES (?,?,?)').bind("t-big", "dedicated", "HYPERDRIVE_BIG").run();
});

const resolve = (org: string) => resolveTenant(env.DB, { sub: "t-user", [ORG_CLAIM]: org });

describe("tier", () => {
  it("a company with no tenant row is shared", async () => {
    const r = await resolve("t-shared");
    expect("ctx" in r && r.ctx).toMatchObject({ tier: "shared", dbBinding: null, role: "member" });
  });

  it("a dedicated company carries its binding name", async () => {
    const r = await resolve("t-big");
    expect("ctx" in r && r.ctx).toMatchObject({ tier: "dedicated", dbBinding: "HYPERDRIVE_BIG" });
  });

  it("the database itself refuses a dedicated company without a binding, and a made-up tier", async () => {
    const insert = (tier: string, binding: string | null) =>
      env.DB.prepare('INSERT INTO "tenant" ("org_id","tier","db_binding") VALUES (?,?,?)').bind("t-broken", tier, binding).run();
    await expect(insert("dedicated", null)).rejects.toThrow();
    await expect(insert("shared", "HYPERDRIVE_BIG")).rejects.toThrow();
    await expect(insert("platinum", null)).rejects.toThrow();
  });

  it("the tier is re-read on every request", async () => {
    await env.DB.prepare('INSERT OR REPLACE INTO "tenant" ("org_id","tier","db_binding") VALUES (?,?,?)').bind("t-shared", "dedicated", "HYPERDRIVE_X").run();
    const moved = await resolve("t-shared");
    expect("ctx" in moved && moved.ctx.tier).toBe("dedicated");
    await env.DB.prepare('DELETE FROM "tenant" WHERE "org_id" = ?').bind("t-shared").run();
    const back = await resolve("t-shared");
    expect("ctx" in back && back.ctx.tier).toBe("shared");
  });

  it("a user is never given the tier of a company they don't belong to", async () => {
    const r = await resolveTenant(env.DB, { sub: "someone-else", [ORG_CLAIM]: "t-big" });
    expect("response" in r && r.response.status).toBe(403);
  });
});
