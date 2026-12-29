// Which company a new connection speaks for (src/company-choice.ts).
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { companyForToken, mustChooseCompany, pickedCompany } from "../src/company-choice";
import { selectCompanyPage } from "../src/pages";
import schema from "../migrations/0001_auth.sql?raw";

const now = new Date().toISOString();

beforeAll(async () => {
  await env.DB.exec(schema.replaceAll("create table", "create table if not exists"));
  for (const org of ["c-one", "c-two", "c-other"]) {
    await env.DB.prepare('INSERT OR IGNORE INTO "organization" ("id","name","slug","createdAt") VALUES (?,?,?,?)').bind(org, org, org, now).run();
  }
  for (const u of ["solo", "multi"]) {
    await env.DB.prepare('INSERT OR IGNORE INTO "user" ("id","name","email","emailVerified","createdAt","updatedAt") VALUES (?,?,?,?,?,?)').bind(u, u, `${u}@c.example`, 1, now, now).run();
  }
  const member = (u: string, org: string, at: string) =>
    env.DB.prepare('INSERT OR REPLACE INTO "member" ("id","organizationId","userId","role","createdAt") VALUES (?,?,?,?,?)').bind(`m-${u}-${org}`, org, u, "member", at).run();
  await member("solo", "c-one", "2026-01-01T00:00:00Z");
  await member("multi", "c-one", "2026-01-01T00:00:00Z");
  await member("multi", "c-two", "2026-02-01T00:00:00Z");
});

describe("must the person choose a company?", () => {
  it("only when they belong to more than one", async () => {
    expect(await mustChooseCompany(env.DB, "solo", false)).toBe(false);
    expect(await mustChooseCompany(env.DB, "multi", false)).toBe(true);
  });

  it("not again once they come back from the chooser page", async () => {
    expect(await mustChooseCompany(env.DB, "multi", true)).toBe(false);
  });
});

describe("which company goes into the token", () => {
  it("is the pick, when the user is a member of it", async () => {
    expect(await companyForToken(env.DB, "multi", "c-two")).toBe("c-two");
  });

  it("falls back to the oldest company without a pick", async () => {
    expect(await companyForToken(env.DB, "multi")).toBe("c-one");
    expect(await companyForToken(env.DB, "solo")).toBe("c-one");
  });

  it("never uses a company the user does not belong to", async () => {
    expect(await companyForToken(env.DB, "solo", "c-other")).toBe("c-one");
    expect(await companyForToken(env.DB, "multi", "c-other")).toBe("c-one");
    expect(await companyForToken(env.DB, "nobody", "c-two")).toBeUndefined();
  });

  it("a removed member's old pick stops working", async () => {
    await env.DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind("multi", "c-two").run();
    expect(await companyForToken(env.DB, "multi", "c-two")).toBe("c-one");
  });
});

describe("the session's pick", () => {
  it("reads the active company, ignoring anything that is not text", () => {
    expect(pickedCompany({ activeOrganizationId: "c-two" })).toBe("c-two");
    expect(pickedCompany({})).toBeUndefined();
    expect(pickedCompany({ activeOrganizationId: 5 })).toBeUndefined();
    expect(pickedCompany({ activeOrganizationId: "" })).toBeUndefined();
  });
});

describe("the chooser page", () => {
  it("is plain text only, with a locked-down policy", async () => {
    const res = selectCompanyPage();
    const html = await res.text();
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(html).toContain("/api/auth/organization/set-active");
    expect(html).not.toContain("innerHTML");
  });
});
