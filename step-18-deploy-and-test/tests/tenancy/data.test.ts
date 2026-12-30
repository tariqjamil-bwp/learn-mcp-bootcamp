// CROSS-TENANT DATA TESTS: one shared-tier company and one dedicated-tier company, each in its
// OWN real Postgres (PGlite), and every way across the line that the data layer must refuse.
//   acme = shared tier    -> database "shared"  (same tables as every small company)
//   big  = dedicated tier -> database "dedicated" (its own database, reached by HYPERDRIVE_BIG)
// Only the `pg` driver is replaced: the router, forTenant, the SQL and the policies are real.
// Each test acts as one company and tries to reach the other. It passes only if it FAILS.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pg = vi.hoisted(() => ({
  dbs: {} as Record<string, import("@electric-sql/pglite").PGlite>,
  used: [] as string[],
}));
vi.mock("pg", () => ({
  // The connection string decides which database answers, like Hyperdrive does in production.
  Client: class {
    private db: import("@electric-sql/pglite").PGlite;
    constructor(config: { connectionString: string }) {
      pg.used.push(config.connectionString);
      this.db = config.connectionString.startsWith("postgres://dedicated-big") ? pg.dbs.dedicated! : pg.dbs.shared!;
    }
    async connect() { await this.db.exec("SET ROLE stockroom_app"); }
    query(text: string, params: unknown[] = []) { return this.db.query(text, params); }
    async end() { await this.db.exec("RESET ROLE"); }
  },
}));
import { env } from "cloudflare:workers";
import { connectionFor, forTenant } from "../../src/db";
import { handler } from "../../src/mcp";
import { type TenantContext, runAs } from "../../src/tenant";
import { tenantKey } from "../../src/tenant-names";

const ACME: TenantContext = { orgId: "acme", userId: "ana", role: "admin", tier: "shared", dbBinding: null };
const BIG: TenantContext = { orgId: "big", userId: "bea", role: "admin", tier: "dedicated", dbBinding: "HYPERDRIVE_BIG" };

const admin = async (which: "shared" | "dedicated", sql: string, params: unknown[] = []) =>
  (await pg.dbs[which]!.query<Record<string, unknown>>(sql, params)).rows;

async function seed(which: "shared" | "dedicated", org: string, price: number) {
  const s = `secret-${org}`;
  await admin(which, "INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, $2)", [org, s, `${s}@example.com`]);
  await admin(which, "INSERT INTO categories (org_id, name) VALUES ($1, $2)", [org, s]);
  await admin(which, "INSERT INTO products (org_id, category_id, name, list_price) SELECT $1, category_id, $2, $3 FROM categories WHERE org_id = $1", [org, s, price]);
  await admin(which, "INSERT INTO orders (org_id, order_no, customer_id, order_date) SELECT $1, $2, customer_id, '2026-01-15' FROM customers WHERE org_id = $1", [org, s]);
  await admin(which, "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, o.order_id, p.product_id, 1, p.list_price FROM orders o JOIN products p ON p.org_id = o.org_id WHERE o.org_id = $1", [org]);
}

beforeAll(async () => {
  // The SAME numbered migrations on both databases: that is the rule for a dedicated tier.
  for (const which of ["shared", "dedicated"] as const) {
    pg.dbs[which] = new PGlite({ extensions: { vector } });
    for (const file of readdirSync("db/migrations").sort()) await pg.dbs[which]!.exec(readFileSync(`db/migrations/${file}`, "utf8"));
  }
  await seed("shared", "acme", 111);
  await seed("dedicated", "big", 7000);
}, 120_000);

beforeEach(() => { pg.used.length = 0; });

let nextId = 1;
async function callTool(name: string, args: Record<string, unknown>, who: TenantContext) {
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: nextId++, method: "tools/call",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
        name, arguments: args,
      },
    }),
  });
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const res = await runAs(who, () => handler(request, {} as Env, ctx));
  const body = (await res.json()) as { result?: { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, any> } };
  if (!body.result) throw new Error(JSON.stringify(body));
  return body.result;
}

describe("routing: each company reaches its own database, and only that one", () => {
  it("a shared company uses the shared connection, a dedicated company its own", async () => {
    expect(connectionFor(ACME)).toBe(env.HYPERDRIVE.connectionString);
    expect(connectionFor(BIG)).toBe((env as unknown as Record<string, { connectionString: string }>).HYPERDRIVE_BIG!.connectionString);
    expect(connectionFor(ACME)).not.toBe(connectionFor(BIG));
  });

  it("every tool call opens exactly the connection of the caller's tier", async () => {
    await callTool("list_orders", {}, ACME);
    // One for the orders, one for the currency when it is not cached. Never another company's.
    expect(new Set(pg.used)).toEqual(new Set([env.HYPERDRIVE.connectionString]));
    pg.used.length = 0;
    await callTool("list_orders", {}, BIG);
    expect(new Set(pg.used)).toEqual(new Set([(env as unknown as Record<string, { connectionString: string }>).HYPERDRIVE_BIG!.connectionString]));
  });

  it("each company sees its own rows, from its own database, through the same tool", async () => {
    const mine = await callTool("list_orders", {}, ACME);
    const theirs = await callTool("list_orders", {}, BIG);
    expect(JSON.stringify(mine)).toContain("secret-acme");
    expect(JSON.stringify(mine)).not.toContain("secret-big");
    expect(JSON.stringify(theirs)).toContain("secret-big");
    expect(JSON.stringify(theirs)).not.toContain("secret-acme");
  });

  it("a dedicated company with a missing or wrong binding fails closed: no query, no fallback to shared", async () => {
    for (const dbBinding of [null, "HYPERDRIVE_MISSING", "HYPERDRIVE", "DB"]) {
      await expect(forTenant({ orgId: "big", tier: "dedicated", dbBinding }, (q) => q("SELECT 1"))).rejects.toThrow(/not set up/);
    }
    expect(pg.used).toEqual([]);
  });
});

describe("row-level security holds on BOTH tiers", () => {
  it("a query with its WHERE clause removed still returns only the caller's rows (shared and dedicated)", async () => {
    for (const [who, own] of [[ACME, "acme"], [BIG, "big"]] as const) {
      for (const table of ["customers", "categories", "products", "orders", "order_items"]) {
        const seen = await forTenant(who, (q) => q(`SELECT DISTINCT org_id FROM ${table}`)); // no WHERE, on purpose
        expect(seen, `${table} as ${own}`).toEqual([{ org_id: own }]);
      }
    }
  });

  it("even if the router sent a company to the OTHER database, nothing leaks", async () => {
    // Simulates a routing bug: acme is pointed at big's database, and big at the shared one.
    const acmeInBigsDb = { orgId: "acme", tier: "dedicated", dbBinding: "HYPERDRIVE_BIG" } as const;
    const bigInSharedDb = { orgId: "big", tier: "shared", dbBinding: null } as const;
    expect(await forTenant(acmeInBigsDb, (q) => q("SELECT * FROM orders"))).toEqual([]);
    expect(await forTenant(bigInSharedDb, (q) => q("SELECT * FROM orders"))).toEqual([]);
  });

  it("writes are refused too: a company cannot add, change or delete another's rows, on either tier", async () => {
    for (const [who, other] of [[ACME, "big"], [BIG, "acme"]] as const) {
      await expect(forTenant(who, (q) => q("INSERT INTO customers (org_id, name, email) VALUES ($1, 'x', 'x@example.com')", [other]))).rejects.toThrow(/row-level security/);
      expect(await forTenant(who, (q) => q("UPDATE orders SET order_no = 'hacked' WHERE org_id = $1 RETURNING 1", [other]))).toEqual([]);
      expect(await forTenant(who, (q) => q("DELETE FROM orders WHERE org_id = $1 RETURNING 1", [other]))).toEqual([]);
    }
    // (The migrations also load a demo company, so look only at our two companies.)
    expect(await admin("shared", "SELECT order_no FROM orders WHERE org_id = 'acme'")).toEqual([{ order_no: "secret-acme" }]);
    expect(await admin("dedicated", "SELECT order_no FROM orders WHERE org_id = 'big'")).toEqual([{ order_no: "secret-big" }]);
    expect(await admin("shared", "SELECT count(*)::int AS n FROM orders WHERE order_no = 'hacked'")).toEqual([{ n: 0 }]);
    expect(await admin("dedicated", "SELECT count(*)::int AS n FROM orders WHERE order_no = 'hacked'")).toEqual([{ n: 0 }]);
  });

  it("settings rows are per company on both tiers", async () => {
    await callTool("update_company_settings", { currency: "EUR" }, ACME);
    await callTool("update_company_settings", { currency: "GBP" }, BIG);
    expect((await callTool("get_company_settings", {}, ACME)).structuredContent!.currency).toBe("EUR");
    expect((await callTool("get_company_settings", {}, BIG)).structuredContent!.currency).toBe("GBP");
    // Step 17: sales results name the company's own currency, so the model does not guess one.
    for (const [name, args] of [["list_orders", {}], ["get_sales_summary", { group_by: "month" }], ["answer_business_question", { question: "monthly_revenue" }]] as const) {
      for (const [who, currency] of [[ACME, "EUR"], [BIG, "GBP"]] as const) {
        const r = await callTool(name, args, who);
        expect(r.structuredContent!.currency, name).toBe(currency);
        expect(JSON.stringify(r), name).toContain(`Any amounts are in ${currency}.`);
      }
    }
    expect(await admin("shared", "SELECT org_id, currency FROM company_settings")).toEqual([{ org_id: "acme", currency: "EUR" }]);
    expect(await admin("dedicated", "SELECT org_id, currency FROM company_settings")).toEqual([{ org_id: "big", currency: "GBP" }]);
  });
});

describe("guessed identifiers get nowhere", () => {
  it("a made-up paging cursor can't reach the other company's orders", async () => {
    // Cursors are "date|id". Try big's possible order ids, as acme and the other way round.
    for (const id of ["1", "2", "3", "999999"]) {
      const cursor = btoa(`2099-01-01|${id}`);
      for (const [who, other] of [[ACME, "secret-big"], [BIG, "secret-acme"]] as const) {
        const r = await callTool("list_orders", { cursor }, who);
        expect(JSON.stringify(r), `${who.orgId} cursor ${id}`).not.toContain(other);
      }
    }
  });

  it("naming the other company's customer or product in create_order gets the same answer as a stranger", async () => {
    const ask = async (who: TenantContext, email: string, product: string) =>
      (await callTool("create_order", { customer_email: email, items: [{ product, quantity: 1 }] }, who)).content[0]!.text.replace(email, "EMAIL").replace(product, "PRODUCT");
    expect(await ask(ACME, "secret-big@example.com", "secret-acme")).toBe(await ask(ACME, "nobody@example.com", "secret-acme"));
    expect(await ask(BIG, "secret-big@example.com", "secret-acme")).toBe(await ask(BIG, "secret-big@example.com", "no such thing"));
    expect(await admin("dedicated", "SELECT count(*)::int AS n FROM orders WHERE org_id = 'big'")).toEqual([{ n: 1 }]); // nothing was created
  });

  it("no tool accepts a company: org_id and orgId in the arguments change nothing", async () => {
    const r = await callTool("list_orders", { org_id: "big", orgId: "big" }, ACME);
    expect(JSON.stringify(r)).not.toContain("secret-big");
  });
});

describe("keys and names", () => {
  it("the KV key and the object name always start with the company", () => {
    expect(tenantKey(ACME, "settings")).toBe("org:acme:settings");
    expect(tenantKey(BIG, "settings")).toBe("org:big:settings");
    expect(() => tenantKey(ACME, "org:big:settings")).toThrow(); // can't fake the other company's prefix
  });

  it("the cache entries of the two companies are separate", async () => {
    await callTool("get_company_settings", {}, ACME);
    await callTool("get_company_settings", {}, BIG);
    const kv = env.SETTINGS_KV as unknown as { _keys(): string[]; get(k: string, t: string): Promise<{ currency: string }> };
    expect(kv._keys().sort()).toEqual(["org:acme:settings", "org:big:settings"]);
    expect((await kv.get("org:acme:settings", "json")).currency).toBe("EUR");
    expect((await kv.get("org:big:settings", "json")).currency).toBe("GBP");
  });
});
