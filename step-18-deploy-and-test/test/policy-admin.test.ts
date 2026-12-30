// add_policy_document: who may call it, what it validates, and that replacing is all-or-nothing.
// Real Postgres (PGlite) with the real SQL, as the Worker's role, and the deterministic embedder.
import { autoConfirm } from "./confirm-helper";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pg = vi.hoisted(() => ({ db: null as unknown as import("@electric-sql/pglite").PGlite, connections: [] as string[] }));
vi.mock("pg", () => ({
  Client: class {
    constructor(options: { connectionString: string }) { pg.connections.push(options.connectionString); }
    async connect() { await pg.db.exec("SET ROLE stockroom_app"); }
    query(text: string, params: unknown[] = []) { return pg.db.query(text, params); }
    async end() { await pg.db.exec("RESET ROLE"); }
  },
}));
import { env } from "cloudflare:workers";
import { testEmbedText, toVectorText } from "../src/embed-core";
import { forTenant } from "../src/db";
import { runAs } from "../src/tenant";
import { handler } from "../src/mcp";
import { replaceDocument } from "../src/policy-write";
import { UPLOAD_LIMITS, titleToSlug } from "../src/policy-text";

const who = (org: string, role: "admin" | "member") => ({ orgId: org, userId: `user-${org}-${role}`, role, tier: "shared", dbBinding: null }) as const;
const admin = async (sql: string, params: unknown[] = []) => (await pg.db.query<Record<string, any>>(sql, params)).rows;

let nextId = 1;
async function callToolOnce(name: string, args: Record<string, unknown>, org: string, role: "admin" | "member" = "admin") {
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  };
  const method = name === "tools/list" ? "tools/list" : "tools/call";
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(method === "tools/call" ? { "Mcp-Name": name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: { _meta, ...(method === "tools/call" ? { name, arguments: args } : {}) } }),
  });
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const res = await runAs(who(org, role), () => handler(request, {} as Env, ctx));
  return ((await res.json()) as { result?: Record<string, any> }).result ?? { rpcError: true };
}
// Step 16: add_policy_document asks for a confirmation first; this answers it like a user would.
const callTool = (name: string, args: Record<string, unknown>, org: string, role: "admin" | "member" = "admin") =>
  autoConfirm((n, a, w: { org: string; role: "admin" | "member" }) => callToolOnce(n, a, w.org, w.role) as Promise<any>, name, args, { org, role }) as Promise<Record<string, any>>;
const upload = (title: string, text: string, org = "acme", role: "admin" | "member" = "admin") => callTool("add_policy_document", { title, text }, org, role);
const passagesOf = (org: string, doc: string) => admin("SELECT line, content FROM policy_passages WHERE org_id = $1 AND document_id = $2 ORDER BY line", [org, doc]);
const versionOf = async (org: string, doc: string) => (await admin("SELECT version, updated_by FROM policy_documents WHERE org_id = $1 AND document_id = $2", [org, doc]))[0];

beforeAll(async () => {
  pg.db = new PGlite({ extensions: { vector } });
  for (const file of readdirSync("db/migrations").sort()) await pg.db.exec(readFileSync(`db/migrations/${file}`, "utf8"));
  // Zed already holds a document with the SAME id an acme admin will use below.
  await admin("INSERT INTO policy_documents (org_id, document_id, title) VALUES ('zed', 'returns-policy', 'Returns policy')");
  await admin(
    "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ('zed', 'returns-policy', 1, 'Zed keeps its own return rule.', $1::vector)",
    [toVectorText(testEmbedText("Zed keeps its own return rule."))],
  );
}, 60_000);

beforeEach(() => { pg.connections.length = 0; });

describe("who may add a policy document", () => {
  it("refuses a member before anything else: no AI call, no database connection, nothing written", async () => {
    const stub = env as unknown as Record<string, unknown>;
    const saved = { embedder: stub.EMBEDDER, ai: stub.AI };
    const run = vi.fn(async () => ({ data: [] }));
    stub.EMBEDDER = undefined; // the real-model path, so a call to it would show in `run`
    stub.AI = { run };
    try {
      // Even a document that would fail validation gets the role error, not a validation error.
      for (const text of ["1. A fine rule.", "not a rule at all", "x".repeat(UPLOAD_LIMITS.maxChars + 1)]) {
        const r = await upload("Returns policy", text, "acme", "member");
        expect(r.isError).toBe(true);
        expect(r.content[0].text).toBe("Forbidden: admin role required.");
      }
      expect(run).not.toHaveBeenCalled();
      expect(pg.connections).toEqual([]);
      expect(await passagesOf("acme", "returns-policy")).toEqual([]);
    } finally {
      stub.EMBEDDER = saved.embedder;
      stub.AI = saved.ai;
    }
  });

  it("is marked destructive, not read-only, not idempotent, and tells the model to confirm", async () => {
    const { tools } = await callTool("tools/list", {}, "acme");
    const tool = (tools as any[]).find((t) => t.name === "add_policy_document");
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
    expect(tool.description).toMatch(/confirm/i);
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(["confirmationText", "confirmationToken", "text", "title"]); // step 16: the two confirmation fields
  });
});

describe("creating and replacing", () => {
  it("an admin creates a document, and search_sales_policy finds its new rule", async () => {
    const r = await upload("Returns policy", "1. Gadgets may be returned within 21 days.\n2. Perishable items cannot be returned.");
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ documentId: "returns-policy", title: "Returns policy", version: 1, created: true, rules: 2 });
    expect((await versionOf("acme", "returns-policy"))!.updated_by).toBe("user-acme-admin");

    const found = await callTool("search_sales_policy", { question: "gadgets returned within 21 days" }, "acme", "member");
    expect(found.structuredContent.passages[0]).toMatchObject({ document: "returns-policy", line: 1, title: "Returns policy" });
  });

  it("the same title replaces it: the version rises and the old rules are gone", async () => {
    const r = await upload("Returns policy", "1. Gadgets may be returned within 7 days only.");
    expect(r.structuredContent).toMatchObject({ documentId: "returns-policy", version: 2, created: false, rules: 1 });
    expect(await passagesOf("acme", "returns-policy")).toEqual([{ line: 1, content: "Gadgets may be returned within 7 days only." }]);
    const old = await callTool("search_sales_policy", { question: "perishable items cannot be returned" }, "acme");
    expect(JSON.stringify(old)).not.toContain("Perishable items cannot be returned");
  });

  it("company A replacing a document with the same id as company B's leaves B's untouched", async () => {
    expect(await passagesOf("zed", "returns-policy")).toEqual([{ line: 1, content: "Zed keeps its own return rule." }]);
    expect((await versionOf("zed", "returns-policy"))!.version).toBe(1);
    // ...and zed's admin can replace its own without touching acme's.
    await upload("Returns policy", "1. Zed now has a new rule.", "zed");
    expect(await passagesOf("acme", "returns-policy")).toEqual([{ line: 1, content: "Gadgets may be returned within 7 days only." }]);
    expect((await versionOf("acme", "returns-policy"))!.version).toBe(2);
  });

  it("a failure partway keeps the old version intact", async () => {
    const before = await passagesOf("acme", "returns-policy");
    const versionBefore = await versionOf("acme", "returns-policy");
    const vec = testEmbedText("anything");
    // Two passages with the SAME line number: the passage insert fails AFTER the old rules were deleted.
    const broken = { id: "returns-policy", title: "Returns policy", passages: [{ line: 1, content: "a", vector: vec }, { line: 1, content: "b", vector: vec }] };
    await expect(forTenant(who("acme", "admin"), (q) => replaceDocument(q, "acme", broken, "x", true))).rejects.toThrow();
    expect(await passagesOf("acme", "returns-policy")).toEqual(before);
    expect(await versionOf("acme", "returns-policy")).toEqual(versionBefore);
  });

  it("writes in the order that makes concurrent uploads safe: lock the document row first", async () => {
    const statements: string[] = [];
    const run = async (sql: string, params?: unknown[]) => {
      statements.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
      return pg.db.query(sql, params).then((r) => r.rows as Record<string, unknown>[]);
    };
    const vec = testEmbedText("anything");
    await forTenant(who("acme", "admin"), () =>
      replaceDocument(run, "acme", { id: "order-check", title: "Order check", passages: [{ line: 1, content: "a", vector: vec }] }, "x", true),
    );
    // The upsert (which takes the row lock) comes first; deleting and inserting passages come after it.
    expect(statements).toEqual(["INSERT INTO public.policy_documents", "DELETE FROM public.policy_passages", "INSERT INTO public.policy_passages"]);
  });
});

describe("ids made from titles", () => {
  it("makes a stable lowercase id, and refuses titles that make none", async () => {
    expect(titleToSlug("Returns Policy!")).toBe("returns-policy");
    expect(titleToSlug("  Crédit  Terms 2026 ")).toBe("credit-terms-2026");
    expect(titleToSlug("!!!")).toBe("");
    expect(titleToSlug("واپسی کی پالیسی")).toBe("");
    for (const title of ["!!!", "واپسی کی پالیسی"]) {
      const r = await upload(title, "1. A rule.");
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/at least one letter/i);
    }
    expect(await admin("SELECT 1 FROM policy_documents WHERE org_id = 'acme' AND document_id = ''")).toEqual([]);
  });

  it("two different titles with the same id are refused, and the first document is untouched", async () => {
    const before = await passagesOf("acme", "returns-policy");
    const r = await upload("returns-policy!!", "1. This must not overwrite the returns policy.");
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/already uses the id "returns-policy"/);
    expect(r.content[0].text).toContain("Returns policy"); // names the existing document, so the fix is clear
    expect(await passagesOf("acme", "returns-policy")).toEqual(before);
    expect((await versionOf("acme", "returns-policy"))!.version).toBe(2);
  });
});

describe("limits and malformed input give clear messages", () => {
  const cases: [string, string, string, RegExp][] = [
    ["a title that is too short", "ab", "1. A rule.", /3 to 100 characters/],
    ["a title that is too long", "t".repeat(101), "1. A rule.", /3 to 100 characters/],
    ["text over the size limit", "Big doc", "1. " + "x".repeat(UPLOAD_LIMITS.maxChars), /limit is 20000/],
    ["more rules than allowed", "Many rules", Array.from({ length: UPLOAD_LIMITS.maxRules + 1 }, (_, i) => `${i + 1}. Rule.`).join("\n"), /more than 50 rules/],
    ["a rule that is too long", "Long rule", `1. ${"x".repeat(UPLOAD_LIMITS.maxRuleChars + 1)}`, /Rule 1 is longer than 500/],
    ["text that is not numbered", "Plain text", "Just a sentence.", /Not a numbered rule/],
    ["numbering with a gap", "Gap doc", "1. One.\n3. Three.", /no gaps/],
    ["no rules at all", "Empty doc", "# only a title", /no rules/],
  ];
  for (const [name, title, text, message] of cases) {
    it(`${name}: refused with the fix, and nothing is written`, async () => {
      const r = await upload(title, text);
      expect(r.isError, JSON.stringify(r)).toBe(true);
      expect(r.content[0].text).toMatch(message);
      expect(await admin("SELECT 1 FROM policy_documents WHERE org_id = 'acme' AND document_id IN ('ab', 'big-doc', 'many-rules', 'long-rule', 'plain-text', 'gap-doc', 'empty-doc')")).toEqual([]);
    });
  }

  it("the most rules allowed, each fairly long, are accepted (the 20,000-character total binds before 50 x 500 does)", async () => {
    const rules = Array.from({ length: UPLOAD_LIMITS.maxRules }, (_, i) => `${i + 1}. ${"y".repeat(380)}`).join("\n");
    expect(rules.length).toBeLessThanOrEqual(UPLOAD_LIMITS.maxChars);
    const r = await upload("Max size", rules);
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent.rules).toBe(UPLOAD_LIMITS.maxRules);
  });

  it("gives a short safe error when Workers AI fails, and nothing is written", async () => {
    const stub = env as unknown as Record<string, unknown>;
    const saved = { embedder: stub.EMBEDDER, ai: stub.AI };
    stub.EMBEDDER = undefined;
    stub.AI = { run: async () => { throw new Error("internal boom SELECT * FROM x at /src/y.ts:2"); } };
    try {
      const r = await upload("Embedding fails", "1. A rule.");
      expect(r.isError).toBe(true);
      expect(JSON.stringify(r)).toMatch(/unavailable/);
      expect(JSON.stringify(r)).not.toMatch(/boom|SELECT|\.ts:/);
      expect(await admin("SELECT 1 FROM policy_documents WHERE document_id = 'embedding-fails'")).toEqual([]);
    } finally {
      stub.EMBEDDER = saved.embedder;
      stub.AI = saved.ai;
    }
  });
});
