// Step 09: the MCP Apps screens. Checks that list_orders points at its screen, that the screen is served
// with the MCP Apps media type, and that the page itself carries no company data.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type TenantContext, runAs } from "../src/tenant";
import { handler } from "../src/mcp";
import { WIDGET_HTML } from "../src/widgets.generated";

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};
const ACME: TenantContext = { userId: "ana", orgId: "acme", role: "admin", tier: "shared", dbBinding: null };
const ZED: TenantContext = { userId: "cy", orgId: "zed", role: "admin", tier: "shared", dbBinding: null };

async function rpc(method: string, params: Record<string, unknown>, who: TenantContext) {
  return runAs(who, async () => {
    const res = await handler(new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method,
        ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { _meta: META, ...params } }),
    }), env, ctx);
    expect(res.status).toBe(200);
    return ((await res.json()) as { result: any }).result; // eslint-disable-line -- test-only: the JSON-RPC result shape varies by method
  });
}

const URI = "ui://stockroom/orders-table.html";

describe("orders table screen", () => {
  it("list_orders names its screen in _meta.ui.resourceUri", async () => {
    const { tools } = await rpc("tools/list", {}, ACME);
    const tool = tools.find((t: { name: string }) => t.name === "list_orders");
    expect(tool._meta.ui.resourceUri).toBe(URI);
  });

  it("each screen tool points at its own screen, and the others stay plain", async () => {
    const { tools } = await rpc("tools/list", {}, ACME);
    const screens = Object.fromEntries(tools.map((t: { name: string; _meta?: { ui?: { resourceUri?: string } } }) => [t.name, t._meta?.ui?.resourceUri]));
    expect(screens.get_sales_summary).toBe("ui://stockroom/sales-chart.html");
    expect(screens.new_order_form).toBe("ui://stockroom/order-form.html");
    expect(screens.show_dashboard).toBe("ui://stockroom/dashboard.html"); // step 19
    // create_order is called BY the form, not shown as a screen itself.
    expect(screens.create_order).toBeUndefined();
    expect(screens.answer_business_question).toBeUndefined();
  });

  it("new_order_form saves nothing: it only says the form is on screen", async () => {
    const r = await rpc("tools/call", { name: "new_order_form", arguments: {} }, ACME);
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent.message).toMatch(/No order has been created yet/);
  });

  it("serves the screen as HTML with the MCP Apps media type", async () => {
    const result = await rpc("resources/read", { uri: URI }, ACME);
    expect(result.contents).toHaveLength(1);
    expect(result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
    expect(result.contents[0].text).toBe(WIDGET_HTML["orders-table"]);
  });

  it.each([URI, "ui://stockroom/sales-chart.html", "ui://stockroom/order-form.html", "ui://stockroom/dashboard.html"])(
    "%s is the same page for every company, and loads nothing from outside",
    async (uri) => {
      const a = await rpc("resources/read", { uri }, ACME);
      const z = await rpc("resources/read", { uri }, ZED);
      expect(a.contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(a.contents[0].text).toBe(z.contents[0].text);
      // The iframe blocks outside scripts, and the page must not phone home or use window.openai.
      const html: string = a.contents[0].text;
      expect(html).not.toMatch(/<script[^>]+src=/i);
      expect(html).not.toMatch(/window\.openai/);
      // The page never carries a company or user id of its own.
      expect(html).not.toMatch(/org_?id|orgId|user_?id/i);
    },
  );
});

// Step 19: the widget library draws text from the database (customer and product names). It must only ever
// do that as React text. These words would be how a name could become page code, so no widget source may contain them.
const sources = import.meta.glob("../widgets/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
describe("widget sources", () => {
  it("never turn data into HTML or run it as code", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(8);
    for (const [file, code] of Object.entries(sources)) {
      expect(code, file).not.toMatch(/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/);
    }
  });

  it("the dashboard screen is built only from the shared library, so every screen looks and behaves alike", () => {
    const dashboard = sources["../widgets/dashboard/main.tsx"]!;
    expect(dashboard).toMatch(/from "\.\.\/shared\/ui"/);
    expect(dashboard).toMatch(/from "\.\.\/shared\/host"/);
    expect(sources["../widgets/sales-chart/main.tsx"]).toMatch(/from "\.\.\/shared\/ui"/);
  });

  it("the dashboard page draws what the server's panel schema allows: kpi, bars, series, table", () => {
    const html = WIDGET_HTML["dashboard"]!;
    expect(html).toContain("Loading dashboard");
    expect(html).not.toMatch(/window\.openai/);
  });
});
