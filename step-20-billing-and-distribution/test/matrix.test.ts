// THE DATA MATRIX: two companies, every business table, every sales tool, a real Postgres.
//
// Acting as one company, it tries each way in and must find nothing of the other's.
// PGlite is Postgres running in memory: no Neon account, no network, no real data.
// Only the `pg` driver is replaced, so forTenant, the SQL and the policies are the real ones.
//
// The tools are tried twice, because each guard must hold ALONE:
//   - as the Worker's role: row-level security is on, exactly like production;
//   - with row-level security skipped: only the WHERE org_id = $1 in our own SQL is left.
//     (Otherwise a tool that forgot its WHERE would pass, hidden by the second guard.)
import { autoConfirm } from "./confirm-helper";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const pg = vi.hoisted(() => ({ db: null as unknown as import("@electric-sql/pglite").PGlite, role: "stockroom_app" }));
vi.mock("pg", () => ({
  // Every Client shares ONE session, like a pooled connection. If one call left its
  // company behind, the next call here would inherit it, and a test below would fail.
  Client: class {
    async connect() { await pg.db.exec(`SET ROLE ${pg.role}`); }
    query(text: string, params: unknown[] = []) { return pg.db.query(text, params); }
    async end() { await pg.db.exec("RESET ROLE"); }
  },
}));
import { Client } from "pg";
import { env } from "cloudflare:workers";
import { forTenant } from "../src/db";
import { runAs } from "../src/tenant";
import { handler } from "../src/mcp";
import { QUESTION_NAMES } from "../src/questions";

const COMPANIES = [
  { me: "acme", other: "zed" },
  { me: "zed", other: "acme" },
] as const;
// A shared-tier company, as the tenant module would build it.
const co = (org: string) => ({ orgId: org, tier: "shared", dbBinding: null }) as const;
const TABLES = ["customers", "categories", "products", "orders", "order_items", "company_settings", "company_playbook", "policy_documents", "policy_passages", "imports", "import_rows", "reports", "events", "event_subscribers"];

// Runs as the database's superuser, to set things up and to see the whole truth.
const admin = async (sql: string, params: unknown[] = []) => (await pg.db.query<Record<string, unknown>>(sql, params)).rows;

beforeAll(async () => {
  pg.db = new PGlite({ extensions: { vector } });
  const dir = "db/migrations"; // vitest runs from the step folder
  for (const file of readdirSync(dir).sort()) await pg.db.exec(readFileSync(`${dir}/${file}`, "utf8"));
  // A role that skips row-level security, for the second round of the tools.
  await pg.db.exec("CREATE ROLE rls_skipped BYPASSRLS; GRANT stockroom_app TO rls_skipped;");
  // Every text of a company contains its marker (secret-acme, secret-zed), so a leak is easy to spot.
  for (const [org, price] of [["acme", 111], ["zed", 7000]] as const) {
    const s = `secret-${org}`;
    await admin("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, $2)", [org, s, `${s}@example.com`]);
    await admin("INSERT INTO categories (org_id, name) VALUES ($1, $2)", [org, s]);
    await admin("INSERT INTO products (org_id, category_id, name, list_price) SELECT $1, category_id, $2, $3 FROM categories WHERE org_id = $1", [org, s, price]);
    await admin("INSERT INTO company_settings (org_id, currency) VALUES ($1, 'USD')", [org]);
    await admin("INSERT INTO company_playbook (org_id, sales_targets, product_terms, sign_off_steps, version) VALUES ($1, $2, $2, $2, 3)", [org, s]);
    // A policy document and one passage per company. The document goes first: the passage's
    // foreign key needs it. Any 1,024-number vector will do for a lock test.
    await admin("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'discounts', $2)", [org, s]);
    await admin(
      `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, 'discounts', 1, $2, ('[' || array_to_string(array_fill(0.1::float8, ARRAY[1024]), ',') || ']')::vector)`, [org, s]);
    // Step 12: one import per company, started by the user the rpc helper uses, and one failed row. The reasons carry the marker.
    await admin("INSERT INTO imports (org_id, import_id, started_by, total_rows, batches, reason) VALUES ($1, $2::uuid, $3, 1, 1, $4)", [org, org === "acme" ? "00000000-0000-4000-8000-0000000000a1" : "00000000-0000-4000-8000-0000000000b1", `user-${org}`, s]);
    await admin("INSERT INTO import_rows (org_id, import_id, row_no, status, reason) SELECT org_id, import_id, 1, 'failed', $2 FROM imports WHERE org_id = $1", [org, s]);
    // Step 13: one report per company, waiting for approval. Its numbers carry the marker too.
    await admin(
      "INSERT INTO reports (org_id, report_id, started_by, report_year, status, stage, summary) VALUES ($1, $2::uuid, $3, 2026, 'awaiting_approval', 'waiting for approval', $4::jsonb)",
      [org, org === "acme" ? "00000000-0000-4000-8000-0000000000c1" : "00000000-0000-4000-8000-0000000000d1", `user-${org}`,
        JSON.stringify({ year: 2026, orders: 1, units: 1, revenue: 1, byMonth: [], topProducts: [{ name: s, units: 1, revenue: 1 }], topCustomers: [] })]);
    // Step 15: one event and one webhook subscriber per company. The event's customer name carries the marker.
    await admin("INSERT INTO events (org_id, event_id, name, data, caused_by, dedupe_key) VALUES ($1, $2, 'order.created', $3::jsonb, $4, $5)", [org, `evt_seed_${org}`, JSON.stringify({ orderId: "1", orderNo: "X", orderDate: "2026-01-15", total: 1, customer: s }), `user-${org}`, `seed:${org}`]);
    await admin("INSERT INTO event_subscribers (org_id, user_id, sub_id, event_name, expires_at) VALUES ($1, $2, $3, 'order.created', now() + interval '1 hour')", [org, `user-${org}`, `sub_${s}`]);
    await admin("INSERT INTO orders (org_id, order_no, customer_id, order_date) SELECT $1, $2, customer_id, '2026-01-15' FROM customers WHERE org_id = $1", [org, s]);
    await admin(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, 1, p.list_price FROM orders o JOIN products p ON p.org_id = o.org_id WHERE o.org_id = $1`, [org]);
  }
}, 60_000);

beforeEach(() => { pg.role = "stockroom_app"; });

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
  const res = await runAs({ userId: `user-${org}`, orgId: org, role: "admin", tier: "shared", dbBinding: null }, () => handler(request, {} as Env, ctx));
  const body = (await res.json()) as { result?: Record<string, any> };
  if (!body.result) throw new Error(JSON.stringify(body));
  return body.result;
}
// Step 16: approve_report (and three more) ask for a confirmation first; this answers it like a user would.
const callTool = (name: string, args: Record<string, unknown>, org: string) => autoConfirm((n, a, o: string) => rpc("tools/call", { name: n, arguments: a }, o, n) as Promise<any>, name, args, org) as Promise<Record<string, any>>;

describe("every business table is locked", () => {
  it("each public table with an org_id has forced row-level security with USING and WITH CHECK", async () => {
    // Read from Postgres itself, so a table added later is checked too.
    const rows = await admin(`
      SELECT c.relname AS name, c.relrowsecurity AND c.relforcerowsecurity AS forced,
             (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies,
             (SELECT bool_and(p.qual LIKE '%org_id = current_setting(''app.tenant_id''%' AND p.with_check IS NOT DISTINCT FROM p.qual)
                FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS both_rules
      FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')`);
    expect(rows.map((r) => r.name).sort()).toEqual([...TABLES].sort());
    for (const r of rows) expect(r, String(r.name)).toMatchObject({ forced: true, policies: 1, both_rules: true });
  });

  it("the Worker's role has no way around the locks", async () => {
    const [role] = await admin("SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = 'stockroom_app'");
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
    // SECURITY DEFINER functions, plain views and materialized views read with their OWNER's rights.
    const doors = await admin(`
      SELECT p.oid::regprocedure::text AS door FROM pg_proc p
      WHERE p.prosecdef AND has_function_privilege('stockroom_app', p.oid, 'EXECUTE')
      UNION ALL
      SELECT c.oid::regclass::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND has_table_privilege('stockroom_app', c.oid, 'SELECT')
        AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce(c.reloptions::text ~ 'security_invoker=(true|on|1)', false)))`);
    expect(doors).toEqual([]);
  });

  for (const table of TABLES) {
    it(`${table}: a query with no company set sees nothing`, async () => {
      await forTenant(co("acme"), (q) => q("SELECT 1")); // a previous call on the same pooled connection
      const client = new Client();
      await client.connect();
      const { rows } = await client.query(`SELECT * FROM ${table}`);
      await client.end();
      expect(rows).toEqual([]);
    });

    it(`${table}: nobody may TRUNCATE it, not even its owner`, async () => {
      const [r] = await admin(
        `SELECT count(*)::int AS n FROM pg_class c, aclexplode(c.relacl) g WHERE c.oid = $1::regclass AND g.privilege_type = 'TRUNCATE'`, [`public.${table}`]);
      expect(r!.n).toBe(0);
    });

    for (const { me, other } of COMPANIES) {
      it(`${table}: ${me} can't read, add, change, move or delete ${other}'s rows`, async () => {
        const before = await admin(`SELECT * FROM ${table} WHERE org_id = $1`, [other]);
        const seen = await forTenant(co(me), (q) => q(`SELECT DISTINCT org_id FROM ${table}`)); // no WHERE, on purpose
        expect(seen).toEqual([{ org_id: me }]);
        await expect(forTenant(co(me), (q) => q(`INSERT INTO ${table} (org_id) VALUES ($1)`, [other]))).rejects.toThrow(/row-level security/);
        await expect(forTenant(co(me), (q) => q(`UPDATE ${table} SET org_id = $1`, [other]))).rejects.toThrow(/row-level security/);
        expect(await forTenant(co(me), (q) => q(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1 RETURNING 1`, [other]))).toEqual([]);
        expect(await forTenant(co(me), (q) => q(`DELETE FROM ${table} WHERE org_id = $1 RETURNING 1`, [other]))).toEqual([]);
        expect(await admin(`SELECT * FROM ${table} WHERE org_id = $1`, [other])).toEqual(before);
      });
    }
  }
});

// Every tool that reads Neon, with every choice it offers. The tools that read or change only
// D1 (list_company_members, list_my_companies, invite_member, remove_member) are covered in tools.test.ts.
const READS: [string, Record<string, unknown>][] = [
  ["describe_schema", {}],
  ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question }]),
  ...["total_revenue", "revenue_by_city", "product_prices"].map((topic): [string, Record<string, unknown>] => ["compare_designs", { topic }]),
  ["get_company_settings", {}],
  ["get_import_status", {}],
  ["get_report_status", {}],
  ["list_orders", {}],
  ["list_recent_events", {}],
  ["list_recent_events", { name: "order.created", limit: 50 }],
  ["list_orders", { customer: "secret", product: "secret" }],
  ...["month", "product", "customer"].map((group_by): [string, Record<string, unknown>] => ["get_sales_summary", { group_by }]),
  // Step 19: every view of the dashboard, with and without a period, against the real database and row-level security.
  ...["overview", "trend", "forecast", "top_products", "top_customers", "recent_orders"].flatMap((view): [string, Record<string, unknown>][] => [
    ["show_dashboard", { view }],
    ["show_dashboard", { view, period: "all" }],
  ]),
];

it("the matrix covers every tool the server offers", async () => {
  const { tools } = await rpc("tools/list", {}, "acme");
  const covered = new Set([...READS.map(([name]) => name), "search_sales_policy", "find_products", "add_policy_document", "create_order", "bulk_import_orders", "start_sales_report", "generate_sales_report", "approve_report", "update_company_settings", "update_company_playbook", "list_company_members", "list_my_companies", "invite_member", "remove_member", "new_order_form", "add_to_draft", "view_draft", "clear_draft", "submit_draft", "get_my_plan", "upgrade_plan"]); // get_my_plan and upgrade_plan use D1 and the usage counter, not Neon (test/billing-*.test.ts); new_order_form touches no data (test/widgets.test.ts); the draft tools use a Durable Object, not Neon, and are covered in test/draft.test.ts (submit_draft goes through create_order's SQL, tested above)
  expect((tools as { name: string }[]).map((t) => t.name).sort()).toEqual([...covered].sort());
});

for (const { role, title } of [
  { role: "stockroom_app", title: "every tool, as the Worker's role" },
  { role: "rls_skipped", title: "every tool, with row-level security skipped (our own SQL alone)" },
]) {
  describe(title, () => {
    beforeEach(() => { pg.role = role; });

    for (const { me, other } of COMPANIES) {
      for (const [name, args] of READS) {
        it(`${name} ${JSON.stringify(args)}: ${me} gets nothing of ${other}'s`, async () => {
          const r = await callTool(name, { ...args, org_id: other, orgId: other }, me);
          expect(r.isError, r.content?.[0]?.text).toBeUndefined();
          expect(JSON.stringify(r)).not.toContain(`secret-${other}`);
        });
      }

      // Names can't show a leak inside a SUM or a COUNT, so the numbers are checked exactly.
      it(`${me}'s totals and row counts are exactly its own`, async () => {
        const [own] = await admin(
          "SELECT sum(quantity * unit_price)::float8 AS revenue, count(DISTINCT order_id)::int AS orders, sum(quantity)::int AS units FROM order_items WHERE org_id = $1", [me]);
        expect((await callTool("get_sales_summary", { group_by: "month" }, me)).structuredContent.totals).toEqual(own);
        // Step 19: the dashboard's four KPI cards are the same exact numbers (all time), and nothing of the other company.
        const cards = (await callTool("show_dashboard", { view: "overview", period: "all" }, me)).structuredContent.panels.filter((p: { type: string }) => p.type === "kpi");
        expect(cards.slice(0, 3).map((c: { value: number }) => c.value)).toEqual([own!.revenue, own!.orders, own!.units]);
        const months = (await callTool("answer_business_question", { question: "monthly_revenue" }, me)).structuredContent.rows;
        expect(months.reduce((sum: number, m: { revenue: number }) => sum + m.revenue, 0)).toBe(own!.revenue);
        expect((await callTool("compare_designs", { topic: "total_revenue" }, me)).structuredContent.normalized[0].revenue).toBe(own!.revenue);
        const orders = (await callTool("list_orders", { limit: 50 }, me)).structuredContent.orders;
        expect(orders).toHaveLength(own!.orders as number);
        for (const { table, rows } of (await callTool("describe_schema", {}, me)).structuredContent.rowCounts) {
          expect(rows, table).toBe((await admin(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [me]))[0]!.n);
        }
      });

      it(`create_order: ${me} gets the same "not found" for ${other}'s data as for data that doesn't exist`, async () => {
        const ask = async (email: string, product: string) =>
          (await callTool("create_order", { customer_email: email, items: [{ product, quantity: 1 }] }, me)).content[0].text.replace(email, "EMAIL").replace(product, "PRODUCT");
        const mine = `secret-${me}`;
        const theirs = `secret-${other}`;
        expect(await ask(`${theirs}@example.com`, mine)).toBe(await ask("nobody@example.com", mine));
        expect(await ask(`${mine}@example.com`, theirs)).toBe(await ask(`${mine}@example.com`, "no such thing"));
      });

      it(`create_order: ${me}'s new order lands in ${me} only`, async () => {
        const count = async (org: string) => (await admin("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [org]))[0]!.n as number;
        const [mineBefore, theirsBefore] = [await count(me), await count(other)];
        const r = await callTool("create_order", { customer_email: `secret-${me}@example.com`, items: [{ product: `secret-${me}`, quantity: 1 }], org_id: other }, me);
        expect(r.isError, r.content?.[0]?.text).toBeUndefined();
        expect([await count(me), await count(other)]).toEqual([mineBefore + 1, theirsBefore]);
      });
    }
  });
}

// Step 12: an import id belongs to one person in one company. Asking for another company's id looks exactly like asking for one that doesn't exist.
for (const { role, title } of [
  { role: "stockroom_app", title: "as the Worker's role" },
  { role: "rls_skipped", title: "with row-level security skipped (our own SQL alone)" },
]) {
  describe(`get_import_status ${title}`, () => {
    beforeEach(() => { pg.role = role; });
    for (const { me, other } of COMPANIES) {
      const idOf = (org: string) => (org === "acme" ? "00000000-0000-4000-8000-0000000000a1" : "00000000-0000-4000-8000-0000000000b1");
      it(`${me} sees its own import, and ${other}'s id gets the same answer as an id that doesn't exist`, async () => {
        const own = await callTool("get_import_status", { import_id: idOf(me) }, me);
        expect(own.isError, own.content?.[0]?.text).toBeUndefined();
        expect(own.structuredContent.imports[0]).toMatchObject({ importId: idOf(me), rowsFailed: 1 });
        const theirs = await callTool("get_import_status", { import_id: idOf(other) }, me);
        const nothing = await callTool("get_import_status", { import_id: "00000000-0000-4000-8000-0000000000ff" }, me);
        expect(theirs.isError).toBe(true);
        expect(theirs.content[0].text).toBe(nothing.content[0].text);
        expect(JSON.stringify(theirs)).not.toContain(`secret-${other}`);
      });
    }
  });
}

// Step 13: a report id belongs to one company. Asking for another company's id looks exactly like asking for one that doesn't exist,
// and approving it sends nothing to its Workflow run.
for (const { role, title } of [
  { role: "stockroom_app", title: "as the Worker's role" },
  { role: "rls_skipped", title: "with row-level security skipped (our own SQL alone)" },
]) {
  describe(`reports ${title}`, () => {
    beforeEach(() => { pg.role = role; (env.REPORT_WORKFLOW as unknown as { _reset(): void })._reset(); });
    for (const { me, other } of COMPANIES) {
      const idOf = (org: string) => (org === "acme" ? "00000000-0000-4000-8000-0000000000c1" : "00000000-0000-4000-8000-0000000000d1");
      const none = "00000000-0000-4000-8000-0000000000ff";
      it(`${me} sees its own report, and ${other}'s id gets the same answer as an id that doesn't exist`, async () => {
        const own = await callTool("get_report_status", { report_id: idOf(me) }, me);
        expect(own.isError, own.content?.[0]?.text).toBeUndefined();
        expect(own.structuredContent.reports[0]).toMatchObject({ reportId: idOf(me), state: "waiting_for_approval" });
        const theirs = await callTool("get_report_status", { report_id: idOf(other) }, me);
        const nothing = await callTool("get_report_status", { report_id: none }, me);
        expect(theirs.isError).toBe(true);
        expect(theirs.content[0].text).toBe(nothing.content[0].text);
        expect(JSON.stringify(theirs)).not.toContain(`secret-${other}`);
      });
      it(`${me} cannot approve ${other}'s report, and nothing is sent to its run`, async () => {
        const runs = (env.REPORT_WORKFLOW as unknown as { _runs(): Map<string, { events: unknown[] }> })._runs();
        const theirs = await callTool("approve_report", { report_id: idOf(other) }, me);
        const nothing = await callTool("approve_report", { report_id: none }, me);
        expect(theirs.isError).toBe(true);
        expect(theirs.content[0].text).toBe(nothing.content[0].text);
        expect([...runs.values()].flatMap((r) => r.events)).toEqual([]);
      });
    }
  });
}

describe("company settings", () => {
  it("each company has its own settings and its own cache key", async () => {
    await callTool("update_company_settings", { currency: "EUR", sales_threshold: 500 }, "acme");
    expect((await callTool("get_company_settings", {}, "acme")).structuredContent).toMatchObject({ currency: "EUR", sales_threshold: 500 });
    expect((await callTool("get_company_settings", {}, "zed")).structuredContent).toMatchObject({ currency: "USD", sales_threshold: 0 });
    const keys = (env.SETTINGS_KV as unknown as { _keys(): string[] })._keys();
    expect(keys.sort()).toEqual(["org:acme:settings", "org:zed:settings"]);
  });

  it("an update clears the cache, so the next read sees the new value", async () => {
    await callTool("get_company_settings", {}, "acme"); // fills the cache
    await callTool("update_company_settings", { currency: "GBP" }, "acme");
    expect((await callTool("get_company_settings", {}, "acme")).structuredContent.currency).toBe("GBP");
  });

  it("a company cannot change another company's settings, even by naming it", async () => {
    await callTool("update_company_settings", { currency: "JPY", org_id: "acme" }, "zed"); // org_id is not an input
    expect((await admin("SELECT currency FROM company_settings WHERE org_id = 'acme'"))[0]!.currency).not.toBe("JPY");
    expect((await admin("SELECT currency FROM company_settings WHERE org_id = 'zed'"))[0]!.currency).toBe("USD");
  });
});

// Skills over MCP, on a real Postgres: the playbook skill must hold only the caller's own rows.
const PLAYBOOK_URI = "skill://company-playbook/SKILL.md";
for (const { role, title } of [
  { role: "stockroom_app", title: "as the Worker's role" },
  { role: "rls_skipped", title: "with row-level security skipped (our own SQL alone)" },
]) {
  describe(`skills ${title}`, () => {
    beforeEach(() => { pg.role = role; });

    for (const { me, other } of COMPANIES) {
      it(`${me} gets only its own playbook through skills/list, skills/get and resources/read`, async () => {
        const listed = await rpc("skills/list", { org_id: other, orgId: other }, me);
        const got = await rpc("skills/get", { uri: PLAYBOOK_URI, org_id: other }, me);
        const read = await rpc("resources/read", { uri: PLAYBOOK_URI, org_id: other }, me, PLAYBOOK_URI);
        for (const result of [listed, got, read]) expect(JSON.stringify(result)).not.toContain(`secret-${other}`);
        expect(read.contents[0].text).toContain(`secret-${me}`);
        expect(listed.cacheScope).toBe("private");
        expect(got.cacheScope).toBe("private");
      });

      it(`${me} saves its own playbook, and ${other}'s row and version stay as they were`, async () => {
        const before = await admin("SELECT * FROM company_playbook WHERE org_id = $1", [other]);
        const r = await callTool("update_company_playbook", { sales_targets: `new-${me}`, org_id: other }, me); // org_id is not an input
        if (r.isError === undefined) throw new Error("a strict schema should have refused org_id");
        const ok = await callTool("update_company_playbook", { sales_targets: `new-${me}` }, me);
        expect(ok.isError, ok.content?.[0]?.text).toBeUndefined();
        expect(await admin("SELECT * FROM company_playbook WHERE org_id = $1", [other])).toEqual(before);
        const [mine] = await admin("SELECT sales_targets, product_terms, version FROM company_playbook WHERE org_id = $1", [me]);
        expect(mine!.sales_targets).toBe(`new-${me}`);
        expect(mine!.product_terms).toBe(`secret-${me}`); // not sent, so unchanged
        expect(mine!.version).toBeGreaterThan(3);
      });
    }
  });
}

it("the database itself refuses a playbook text over 600 characters", async () => {
  pg.role = "stockroom_app";
  await expect(forTenant(co("acme"), (q) => q("UPDATE company_playbook SET sales_targets = repeat('x', 601) WHERE org_id = 'acme'"))).rejects.toThrow(/check constraint/);
});
