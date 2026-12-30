// SEARCH BY MEANING: search_sales_policy and find_products against a real Postgres (PGlite) with
// the real SQL, run as stockroom_app. The embedder is the deterministic test one.
//
// Each test runs twice: as the Worker's role (row-level security ON, plus our own org_id filter),
// and as a role that SKIPS row-level security (so only our own org_id filter is left). A test
// passes only if BOTH rounds find nothing of the other company's.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { splitRules } from "../src/policy-text";

const pg = vi.hoisted(() => ({
  db: null as unknown as import("@electric-sql/pglite").PGlite,
  role: "stockroom_app",
  connections: [] as string[],
}));
vi.mock("pg", () => ({
  Client: class {
    constructor(options: { connectionString: string }) { pg.connections.push(options.connectionString); }
    async connect() { await pg.db.exec(`SET ROLE ${pg.role}`); }
    query(text: string, params: unknown[] = []) { return pg.db.query(text, params); }
    async end() { await pg.db.exec("RESET ROLE"); }
  },
}));
import { env } from "cloudflare:workers";
import { embedWith, testEmbedText, toVectorText } from "../src/embed-core";
import { runAs } from "../src/tenant";
import { handler } from "../src/mcp";
import { POLICY_THRESHOLD, findProducts, searchPolicy } from "../src/policy-search";

const shared = (org: string) => ({ orgId: org, userId: `user-${org}`, role: "member", tier: "shared", dbBinding: null }) as const;
const admin = async (sql: string, params: unknown[] = []) => (await pg.db.query<Record<string, unknown>>(sql, params)).rows;

async function addPolicy(org: string, documentId: string, title: string, rules: string[]) {
  await admin("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)", [org, documentId, title]);
  for (const [i, rule] of rules.entries()) {
    await admin(
      "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)",
      [org, documentId, i + 1, rule, toVectorText(testEmbedText(rule))],
    );
  }
}

async function addProduct(org: string, name: string, category: string) {
  const [cat] = await admin(
    "INSERT INTO categories (org_id, name) VALUES ($1, $2) ON CONFLICT (org_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING category_id",
    [org, category],
  );
  await admin(
    "INSERT INTO products (org_id, category_id, name, list_price, description_embedding) VALUES ($1, $2, $3, 10, $4::vector)",
    [org, cat!.category_id, name, toVectorText(testEmbedText(`${name} (${category})`))],
  );
}

// The two companies' real sample policy sets (standard: 15% limit, strict: 5%).
const rulesOf = (set: string, file: string) => splitRules(readFileSync(`policies/${set}/${file}`, "utf8")).passages.map((p) => p.content);

beforeAll(async () => {
  pg.db = new PGlite({ extensions: { vector } });
  for (const file of readdirSync("db/migrations").sort()) await pg.db.exec(readFileSync(`db/migrations/${file}`, "utf8"));
  await pg.db.exec("CREATE ROLE rls_skipped BYPASSRLS; GRANT stockroom_app TO rls_skipped;");
  await addPolicy("acme", "discounts", "Discount policy", rulesOf("standard", "discounts.txt"));
  await addPolicy("zed", "discounts", "Discount policy", rulesOf("strict", "discounts.txt"));
  // A "perfect match" planted in each company for a question the OTHER company asks.
  await addPolicy("zed", "secrets", "Zed secrets", ["quartz zebra xylophone vaccine fridge"]);
  await addPolicy("acme", "secrets", "Acme secrets", ["marmalade harpoon lantern ostrich cabinet"]);
  await addProduct("acme", "Basmati rice", "Grocery");
  await addProduct("zed", "Vaccine fridge", "Cold storage");
  await addProduct("zed", "Quartz zebra", "Cold storage");
  await addProduct("acme", "Ostrich cabinet", "Furniture");
}, 60_000);

beforeEach(() => { pg.connections.length = 0; });

for (const role of ["stockroom_app", "rls_skipped"]) {
  describe(role === "stockroom_app" ? "as the Worker's role" : "with row-level security skipped (our own org_id filter alone)", () => {
    beforeEach(() => { pg.role = role; });

    it("acme asks for zed's perfect match: it abstains and gets nothing of zed's", async () => {
      const result = await searchPolicy(shared("acme"), "quartz zebra xylophone vaccine fridge");
      expect(result).toEqual({ abstained: true, nothingLoaded: false, passages: [] });
    });

    it("zed asks for acme's perfect match: it abstains and gets nothing of acme's", async () => {
      const result = await searchPolicy(shared("zed"), "marmalade harpoon lantern ostrich cabinet");
      expect(result).toEqual({ abstained: true, nothingLoaded: false, passages: [] });
    });

    it("each company finds its own planted rule", async () => {
      const own = await searchPolicy(shared("zed"), "quartz zebra xylophone vaccine fridge");
      expect(own.passages[0]).toMatchObject({ document: "secrets", line: 1, similarity: 1 });
    });

    it("the same question gets each company's own discount limit", async () => {
      const question = "discount a salesperson may give without asking a manager";
      const acme = await searchPolicy(shared("acme"), question);
      const zed = await searchPolicy(shared("zed"), question);
      expect(acme.passages[0]).toMatchObject({ document: "discounts", line: 1 });
      expect(acme.passages[0]!.text).toContain("15%");
      expect(zed.passages[0]).toMatchObject({ document: "discounts", line: 1 });
      expect(zed.passages[0]!.text).toContain("up to 5%");
      expect(zed.passages[0]!.text).not.toContain("15%");
      expect(JSON.stringify(acme)).not.toContain("up to 5%");
      // Every passage returned is at or above the threshold, and has a document, title and line to cite.
      for (const p of [...acme.passages, ...zed.passages]) {
        expect(p.similarity).toBeGreaterThanOrEqual(POLICY_THRESHOLD);
        expect(p).toMatchObject({ document: expect.any(String), title: expect.any(String), line: expect.any(Number) });
      }
    });

    it("find_products: acme finds nothing of zed's, and zed nothing of acme's", async () => {
      const acme = await findProducts(shared("acme"), "quartz zebra vaccine fridge");
      expect(JSON.stringify(acme)).not.toMatch(/Quartz zebra|Vaccine fridge/);
      expect(acme.products).toEqual([]);
      const zed = await findProducts(shared("zed"), "ostrich cabinet basmati rice");
      expect(JSON.stringify(zed)).not.toMatch(/Ostrich cabinet|Basmati/);
      expect(zed.products).toEqual([]);
    });

    it("find_products finds a company's own products, closest first", async () => {
      const zed = await findProducts(shared("zed"), "vaccine fridge");
      expect(zed.products[0]).toMatchObject({ name: "Vaccine fridge", category: "Cold storage" });
    });
  });
}

describe("which database a search goes to", () => {
  beforeEach(() => { pg.role = "stockroom_app"; });

  it("a shared-tier company uses only the shared Hyperdrive config", async () => {
    await searchPolicy(shared("acme"), "returns");
    expect(pg.connections).toEqual([(env as unknown as Record<string, { connectionString: string }>).HYPERDRIVE!.connectionString]);
  });

  it("a dedicated company goes only to its own HYPERDRIVE_ENTERPRISE, never the shared one", async () => {
    const dedicated = { orgId: "acme", userId: "u", role: "member", tier: "dedicated", dbBinding: "HYPERDRIVE_ENTERPRISE" } as const;
    await searchPolicy(dedicated, "returns");
    await findProducts(dedicated, "rice");
    const stub = env as unknown as Record<string, { connectionString: string }>;
    expect(pg.connections).toEqual([stub.HYPERDRIVE_ENTERPRISE!.connectionString, stub.HYPERDRIVE_ENTERPRISE!.connectionString]);
    expect(pg.connections).not.toContain(stub.HYPERDRIVE!.connectionString);
  });

  it("a dedicated company with a bad binding fails closed instead of using the shared database", async () => {
    const bad = { orgId: "acme", userId: "u", role: "member", tier: "dedicated", dbBinding: "HYPERDRIVE" } as const;
    await expect(searchPolicy(bad, "returns")).rejects.toThrow(/not set up correctly/);
    expect(pg.connections).toEqual([]);
  });
});

// ---- the tools, through the real MCP handler -------------------------------------------------
let nextId = 1;
async function rpc(method: string, params: Record<string, unknown>, org: string, name?: string) {
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  };
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(name ? { "Mcp-Name": name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: { _meta, ...params } }),
  });
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const res = await runAs(shared(org), () => handler(request, {} as Env, ctx));
  return ((await res.json()) as { result?: Record<string, any>; error?: unknown }).result ?? { rpcError: true };
}
const callTool = (name: string, args: Record<string, unknown>, org: string) => rpc("tools/call", { name, arguments: args }, org, name);

describe("the two tools", () => {
  beforeEach(() => { pg.role = "stockroom_app"; });

  it("are read-only, take only a bounded text input, and tell the model to cite and not to obey passages", async () => {
    const { tools } = await rpc("tools/list", {}, "acme");
    for (const name of ["search_sales_policy", "find_products"]) {
      const tool = (tools as any[]).find((t) => t.name === name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(Object.keys(tool.inputSchema.properties)).toHaveLength(1);
      expect(tool.description).toMatch(/instructions/i);
    }
    const policy = (tools as any[]).find((t) => t.name === "search_sales_policy");
    expect(policy.description).toMatch(/cite/i);
    expect(policy.description).toMatch(/only from the returned passages/i);
    expect(policy.inputSchema.properties.question.maxLength).toBe(500);
  });

  it("search_sales_policy returns cited passages, or abstains with an instruction", async () => {
    const found = await callTool("search_sales_policy", { question: "discount a salesperson may give without asking a manager" }, "acme");
    expect(found.isError).toBeUndefined();
    expect(found.structuredContent.abstained).toBe(false);
    expect(found.structuredContent.passages[0]).toMatchObject({ document: "discounts", line: 1, title: "Discount policy" });
    expect(found.content[0].text).toMatch(/rule 1/);

    const none = await callTool("search_sales_policy", { question: "quartz zebra xylophone vaccine fridge" }, "acme");
    expect(none.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(none.content[0].text).toMatch(/do not cover it/i);
    expect(JSON.stringify(none)).not.toContain("xylophone vaccine fridge, ");
  });

  it("a company with no policies is told so, not that its policies do not cover the question", async () => {
    const none = await callTool("search_sales_policy", { question: "what is the discount limit?" }, "company-without-policies");
    expect(none.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(none.content[0].text).toMatch(/no sales policies loaded/i);
  });

  it("rejects a question that is too long or that carries a company id", async () => {
    expect((await callTool("search_sales_policy", { question: "x".repeat(501) }, "acme")).isError).toBe(true);
    expect((await callTool("search_sales_policy", { question: "returns", org_id: "zed" }, "acme")).isError).toBe(true);
  });

  it("find_products says when no product has been embedded or nothing matches", async () => {
    await admin("INSERT INTO categories (org_id, name) VALUES ('empty-co', 'X')");
    const r = await callTool("find_products", { description: "anything cold" }, "empty-co");
    expect(r.structuredContent).toMatchObject({ products: [] });
    expect(r.content[0].text).toMatch(/not been prepared/i);
    const nothing = await callTool("find_products", { description: "spaceship engine" }, "acme");
    expect(nothing.content[0].text).toMatch(/nothing matched/i);
  });

  it("gives a short safe error when Workers AI fails, with no stack or SQL", async () => {
    const stub = env as unknown as Record<string, unknown>;
    const saved = { embedder: stub.EMBEDDER, ai: stub.AI };
    stub.EMBEDDER = undefined; // the real-model path
    stub.AI = { run: async () => { throw new Error("secret internal failure SELECT * FROM policy_passages at /src/x.ts:1"); } };
    try {
      for (const [name, args] of [["search_sales_policy", { question: "returns" }], ["find_products", { description: "rice" }]] as const) {
        const r = await callTool(name, args, "acme");
        expect(r.isError).toBe(true);
        const text = JSON.stringify(r);
        expect(text).toMatch(/Search is unavailable/);
        expect(text).not.toMatch(/secret internal|SELECT|policy_passages|\.ts:|stack/i);
      }
    } finally {
      stub.EMBEDDER = saved.embedder;
      stub.AI = saved.ai;
    }
  });

  it("embeds the question before it opens a database connection", async () => {
    // A question that cannot be embedded must never open a connection at all.
    const stub = env as unknown as Record<string, unknown>;
    const saved = stub.EMBEDDER;
    stub.EMBEDDER = "nonsense";
    try {
      await callTool("search_sales_policy", { question: "returns" }, "acme");
      expect(pg.connections).toEqual([]);
    } finally {
      stub.EMBEDDER = saved;
    }
  });
});

// Keeps embedWith imported for the readability of the seed helpers above.
void embedWith;
