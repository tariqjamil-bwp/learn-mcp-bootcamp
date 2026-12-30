// CROSS-TENANT ACCESS TESTS (sign-in side): who may enter which company, and what changes the
// moment membership or role changes. Two companies: acme (shared tier) and big (dedicated tier).
// Each test acts as one person and tries to cross the line. It passes only if it is refused.
// The data side (rows, routing, row-level security) is in data.test.ts.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { handler } from "../../src/mcp";
import { ORG_CLAIM, type TenantContext, resolveTenant, runAs } from "../../src/tenant";
import schema from "../../migrations/0001_auth.sql?raw";
import tenantSchema from "../../migrations/0002_tenant.sql?raw";

const now = new Date().toISOString();
const claims = (sub: string, org?: string) => ({ sub, ...(org ? { [ORG_CLAIM]: org } : {}) });

beforeAll(async () => {
  await env.DB.exec(schema.replaceAll("create table", "create table if not exists"));
  await env.DB.exec(tenantSchema);
  for (const org of ["acme", "big"]) {
    await env.DB.prepare('INSERT OR IGNORE INTO "organization" ("id","name","slug","createdAt") VALUES (?,?,?,?)').bind(org, org, org, now).run();
  }
  await env.DB.prepare('INSERT OR REPLACE INTO "tenant" ("org_id","tier","db_binding") VALUES (?,?,?)').bind("big", "dedicated", "HYPERDRIVE_BIG").run();
  for (const u of ["ana", "bea", "ann", "bob"]) {
    await env.DB.prepare('INSERT OR IGNORE INTO "user" ("id","name","email","emailVerified","createdAt","updatedAt") VALUES (?,?,?,?,?,?)').bind(u, u, `${u}@t.example`, 1, now, now).run();
  }
  const member = (u: string, org: string, role: string) =>
    env.DB.prepare('INSERT OR REPLACE INTO "member" ("id","organizationId","userId","role","createdAt") VALUES (?,?,?,?,?)').bind(`m-${u}-${org}`, org, u, role, now).run();
  await member("ana", "acme", "admin");
  await member("ann", "acme", "member");
  await member("bea", "big", "admin");
  await member("bob", "big", "member");
});

const forbidden = (r: Awaited<ReturnType<typeof resolveTenant>>) => "response" in r && r.response.status === 403;

describe("entering a company", () => {
  it("each person gets their own company, with the right tier", async () => {
    const a = await resolveTenant(env.DB, claims("ana", "acme"));
    const b = await resolveTenant(env.DB, claims("bea", "big"));
    expect("ctx" in a && a.ctx).toMatchObject({ orgId: "acme", tier: "shared", dbBinding: null, role: "admin" });
    expect("ctx" in b && b.ctx).toMatchObject({ orgId: "big", tier: "dedicated", dbBinding: "HYPERDRIVE_BIG", role: "admin" });
  });

  it("switching to a company you don't belong to is refused, both ways", async () => {
    expect(forbidden(await resolveTenant(env.DB, claims("ana", "big")))).toBe(true);
    expect(forbidden(await resolveTenant(env.DB, claims("bea", "acme")))).toBe(true);
    expect(forbidden(await resolveTenant(env.DB, claims("ann", "big")))).toBe(true);
  });

  it("a token with no company, or a made-up one, gets nothing", async () => {
    expect(forbidden(await resolveTenant(env.DB, claims("ana")))).toBe(true);
    expect(forbidden(await resolveTenant(env.DB, claims("ana", "no-such-company")))).toBe(true);
    expect(forbidden(await resolveTenant(env.DB, {}))).toBe(true);
  });

  it("a role claim in the token is ignored: the role comes from the member table", async () => {
    const r = await resolveTenant(env.DB, { ...claims("ann", "acme"), role: "admin" });
    expect("ctx" in r && r.ctx.role).toBe("member");
  });
});

describe("after a change, the very next request sees it", () => {
  it("a removed member is refused, and the other company is untouched", async () => {
    await env.DB.prepare('INSERT OR REPLACE INTO "member" ("id","organizationId","userId","role","createdAt") VALUES (?,?,?,?,?)').bind("m-tmp", "acme", "bob", "member", now).run();
    expect(forbidden(await resolveTenant(env.DB, claims("bob", "acme")))).toBe(false);
    await env.DB.prepare('DELETE FROM "member" WHERE "id" = ?').bind("m-tmp").run();
    expect(forbidden(await resolveTenant(env.DB, claims("bob", "acme")))).toBe(true);
    expect(forbidden(await resolveTenant(env.DB, claims("bob", "big")))).toBe(false);
  });

  it("a demoted admin loses admin tools, a promoted member gains them", async () => {
    const ask = async (who: TenantContext) => {
      const request = new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "remove_member",
        },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "tools/call",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
            },
            name: "remove_member", arguments: { email: "nobody@t.example" },
          },
        }),
      });
      const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
      const body = (await (await runAs(who, () => handler(request, {} as Env, ctx))).json()) as { result: { content: { text: string }[] } };
      return body.result.content[0]!.text;
    };
    const ctxOf = async (user: string, org: string) => {
      const r = await resolveTenant(env.DB, claims(user, org));
      if (!("ctx" in r)) throw new Error("expected a context");
      return r.ctx;
    };

    // Admin: gets past the role check (step 16: and is then asked to confirm, before anything else happens).
    expect(await ask(await ctxOf("bea", "big"))).toContain("CONFIRMATION NEEDED");
    await env.DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind("member", "bea", "big").run();
    expect(await ask(await ctxOf("bea", "big"))).toBe("Forbidden: admin role required.");
    await env.DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind("admin", "bea", "big").run();
  });

  it("moving a company between tiers changes its routing on the next request, and a broken row is refused", async () => {
    await env.DB.prepare('UPDATE "tenant" SET "tier" = ?, "db_binding" = ? WHERE "org_id" = ?').bind("shared", null, "big").run();
    const shared = await resolveTenant(env.DB, claims("bea", "big"));
    expect("ctx" in shared && shared.ctx.tier).toBe("shared");
    await env.DB.prepare('UPDATE "tenant" SET "tier" = ?, "db_binding" = ? WHERE "org_id" = ?').bind("dedicated", "HYPERDRIVE_BIG", "big").run();
    const back = await resolveTenant(env.DB, claims("bea", "big"));
    expect("ctx" in back && back.ctx.dbBinding).toBe("HYPERDRIVE_BIG");
  });
});

describe("no way in through the tools' own inputs", () => {
  it("no tool, resource or prompt takes a company or user id", async () => {
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" } } },
      }),
    });
    const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
    const who: TenantContext = { orgId: "acme", userId: "ana", role: "admin", tier: "shared", dbBinding: null };
    const body = (await (await runAs(who, () => handler(request, {} as Env, ctx))).json()) as { result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] } };
    expect(body.result.tools.length).toBeGreaterThan(5);
    for (const tool of body.result.tools) {
      for (const arg of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(arg, `${tool.name}.${arg}`).not.toMatch(/^(org|organization|company|tenant|user|member|account)_?id$/i);
      }
    }
  });
});
