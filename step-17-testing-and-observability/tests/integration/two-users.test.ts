// INTEGRATION TESTS: two real users, two companies, over MCP. Ana and Zed sign up, connect through OAuth and call the
// server with their own tokens. Real here: the Worker, Better Auth, D1, KV, the Durable Object, the queues, scopes.
// Only Neon is replaced, because Postgres cannot start inside workerd: `src/db.ts` becomes a tiny store with one set of
// orders per company, which also remembers WHICH company was asked for. That row-level security itself holds on a real
// Postgres is proved by tests/tenancy/data.test.ts and test/matrix.test.ts.
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ opened: [] as string[], orders: new Map<string, string>() }));
vi.mock("../../src/db", () => ({
  forTenant: async (ctx: { orgId: string }, fn: (q: (sql: string) => Promise<unknown[]>) => Promise<unknown>) => {
    store.opened.push(ctx.orgId);
    return fn(async (sql) => (/order_no/.test(sql) && /^\s*(SELECT|WITH)/i.test(sql) ? [{ order_id: "1", order_no: store.orders.get(ctx.orgId) ?? "NONE", order_date: "2026-11-01" }] : []));
  },
}));
import { FULL_CLIENT, type Person, READ_ONLY_CLIENT, callTool, connect, prepareDatabase, rpc, signUp } from "./sign-in";

const ALL = "openid sales:read sales:write company:admin";
let ana: Person, zed: Person;
let anaToken = "", zedToken = "", anaOrg = "", zedOrg = "";
const orgOf = async (p: Person) => (await env.DB.prepare('SELECT "organizationId" AS org FROM "member" WHERE "userId" = ?').bind(p.userId).first<{ org: string }>())!.org;
const tokenFor = async (p: Person, client: string, scope: string) => {
  const { token, refused } = await connect(p, client, scope);
  if (!token) throw new Error(`connect refused: ${refused}`);
  return token;
};

beforeAll(async () => {
  // The scopes are ON here, as in production (the older tests run with them off).
  (env as { SCOPES_ENFORCED: string }).SCOPES_ENFORCED = "true";
  await prepareDatabase();
  ana = await signUp("Ana");
  zed = await signUp("Zed");
  [anaOrg, zedOrg] = [await orgOf(ana), await orgOf(zed)];
  store.orders.set(anaOrg, "ANA-ORDER-1").set(zedOrg, "ZED-ORDER-1");
  anaToken = await tokenFor(ana, FULL_CLIENT, ALL);
  zedToken = await tokenFor(zed, FULL_CLIENT, ALL);
}, 60_000);
beforeEach(() => { store.opened.length = 0; });

describe("signed in over OAuth, each user gets their own company", () => {
  it("two sign-ups make two companies", () => {
    expect(anaOrg).not.toBe(zedOrg);
  });

  it("the tools, the four screens and the skills are all listed", async () => {
    const tools = (await rpc(anaToken, "tools/list")).result.tools as { name: string }[];
    expect(tools).toHaveLength(28);
    const resources = (await rpc(anaToken, "resources/list")).result.resources as { uri: string }[];
    expect(resources.filter((r) => r.uri.startsWith("ui://stockroom/"))).toHaveLength(4);
    expect((await rpc(anaToken, "skills/list")).result.skills).toHaveLength(2);
  });

  it("the same request returns different data, and never opens the other company", async () => {
    const a = JSON.stringify(await callTool(anaToken, "list_orders"));
    expect(a).toContain("ANA-ORDER-1");
    expect(a).not.toContain("ZED-ORDER-1");
    expect(new Set(store.opened)).toEqual(new Set([anaOrg]));
    store.opened.length = 0;
    const z = JSON.stringify(await callTool(zedToken, "list_orders"));
    expect(z).toContain("ZED-ORDER-1");
    expect(z).not.toContain("ANA-ORDER-1");
    expect(new Set(store.opened)).toEqual(new Set([zedOrg]));
  });
});

describe("one user cannot see the other's data", () => {
  it("draft orders (Durable Object): Zed's draft stays empty while Ana's has a line", async () => {
    await callTool(anaToken, "add_to_draft", { product: "Secret Saffron", quantity: 3 });
    expect(JSON.stringify(await callTool(anaToken, "view_draft"))).toContain("Secret Saffron");
    const other = await callTool(zedToken, "view_draft");
    expect(other.structuredContent?.lines).toEqual([]);
    expect(JSON.stringify(other)).not.toContain("Secret Saffron");
  });

  it("members (D1) and settings (KV): only your own company's", async () => {
    const members = JSON.stringify(await callTool(zedToken, "list_company_members"));
    expect(members).toContain("zed@example.com");
    expect(members).not.toContain("ana@example.com");
    // Earlier tests may have cached Zed's settings already. Start from an empty cache.
    for (const { name } of (await env.SETTINGS_KV.list()).keys) await env.SETTINGS_KV.delete(name);
    await callTool(anaToken, "get_company_settings"); // fills Ana's cache entry
    store.opened.length = 0;
    await callTool(zedToken, "get_company_settings");
    expect(store.opened).toEqual([zedOrg]); // Ana's cached copy was not used for Zed
    expect((await env.SETTINGS_KV.list()).keys.every((k) => k.name.includes(anaOrg) || k.name.includes(zedOrg))).toBe(true);
  });

  it("sending the other company's id along changes nothing", async () => {
    await rpc(zedToken, "tools/call", { name: "list_orders", arguments: { org_id: anaOrg, orgId: anaOrg, company: anaOrg } });
    expect(store.opened.every((org) => org === zedOrg)).toBe(true);
  });

  it("a company Zed left is closed at once, even though his token has not expired", async () => {
    await env.DB.prepare('INSERT INTO "member" ("id","organizationId","userId","role","createdAt") VALUES (?,?,?,?,?)').bind("m-tmp", anaOrg, zed.userId, "member", new Date().toISOString()).run();
    // A person in two companies is asked to choose, so this uses his old token: it still says "Zed's company".
    expect(JSON.stringify(await callTool(zedToken, "list_orders"))).not.toContain("ANA-ORDER-1");
    await env.DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(zed.userId).run();
    expect((await rpc(zedToken, "tools/call", { name: "list_orders", arguments: {} })).status).toBe(403);
    await env.DB.prepare('INSERT INTO "member" ("id","organizationId","userId","role","createdAt") VALUES (?,?,?,?,?)').bind("m-zed", zedOrg, zed.userId, "owner", new Date().toISOString()).run();
    expect((await rpc(zedToken, "tools/call", { name: "list_orders", arguments: {} })).status).toBe(200);
  });
});

describe("the read-only client used by the evals", () => {
  it("can read, and is refused by every tool that changes something", async () => {
    const token = await tokenFor(ana, READ_ONLY_CLIENT, "openid sales:read");
    expect((await callTool(token, "list_orders")).isError).toBeUndefined();
    for (const [name, args] of [
      ["create_order", { customer_email: "a@example.com", items: [{ product: "Rice", quantity: 1 }] }],
      ["start_sales_report", { year: 2026 }],
      ["invite_member", { email: "a@example.com" }],
      ["remove_member", { email: "zed@example.com" }],
    ] as const) {
      const result = await callTool(token, name, args);
      expect(result.isError, name).toBe(true);
      expect(result.content[0]!.text, name).toContain("Forbidden: this connection was not given");
    }
  });

  it("cannot ask for more than it was registered with", async () => {
    const { token, refused } = await connect(ana, READ_ONLY_CLIENT, ALL);
    expect(token).toBeUndefined();
    expect(refused).toBe("invalid_scope");
  });
});
