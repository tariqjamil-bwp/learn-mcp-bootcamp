// Step 19: checks the 20 dashboard prompts for free, the way tests/integration/evals.test.ts checks the 30 of step 17.
// A typo in a tool name, or an argument the tool would refuse, would look like a model mistake and cost money to find.
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import set from "../../evals/dashboard-intents.json";
import { type EvalCase, type Expected, type ToolFacts, grade } from "../../evals/grade";
import { factsFrom } from "../../evals/server";
import { READ_ONLY_CLIENT, connect, prepareDatabase, rpc, signUp } from "./sign-in";

const cases = set.cases as unknown as EvalCase[];
type Tool = { name: string; inputSchema: object };
let tools: Tool[] = [];
let facts: ToolFacts = {};

beforeAll(async () => {
  await prepareDatabase();
  const token = (await connect(await signUp("Dana"), READ_ONLY_CLIENT, "openid sales:read")).token!;
  tools = (await rpc(token, "tools/list")).result.tools;
  facts = factsFrom(tools);
}, 60_000);

const example = (e: Expected): unknown => {
  if (Array.isArray(e)) return e.map(example);
  if (e === null || typeof e !== "object") return e;
  if ("contains" in e) return String(e.contains) || "some text";
  if ("anyOf" in e) return example((e.anyOf as Expected[])[0]!);
  return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, example(v as Expected)]));
};

describe("the 20 dashboard prompts", () => {
  it("are 20 with unique ids, ten or more of them for the dashboard, and some that must NOT use it", () => {
    expect(cases).toHaveLength(20);
    expect(new Set(cases.map((c) => c.id)).size).toBe(20);
    expect(cases.filter((c) => c.expect.some((e) => e.tool === "show_dashboard")).length).toBeGreaterThanOrEqual(10);
    expect(cases.filter((c) => c.expect.length > 0 && c.expect.every((e) => e.tool !== "show_dashboard")).length).toBeGreaterThanOrEqual(6);
    expect(cases.filter((c) => c.expect.length === 0)).toHaveLength(1);
  });

  it("every dashboard view has at least one prompt", () => {
    const views = new Set(cases.flatMap((c) => c.expect.filter((e) => e.tool === "show_dashboard").map((e) => (e.args as { view: string }).view)));
    expect([...views].sort()).toEqual(["forecast", "overview", "recent_orders", "top_customers", "top_products", "trend"]);
  });

  it("only name real tools, with arguments those tools accept", () => {
    for (const c of cases) for (const e of c.expect) {
      const tool = tools.find((t) => t.name === e.tool);
      expect(tool, `${c.id}: ${e.tool}`).toBeDefined();
      const checked = z.fromJSONSchema(tool!.inputSchema as never).safeParse(example(e.args));
      expect(checked.success, `${c.id}: ${e.tool} ${checked.error?.message ?? ""}`).toBe(true);
      const known = Object.keys((tool!.inputSchema as { properties?: object }).properties ?? {});
      expect(Object.keys(e.args).filter((k) => !known.includes(k)), c.id).toEqual([]);
    }
  });

  it("name the screen that EVERY expected tool really opens", () => {
    for (const c of cases) if (c.widget) for (const e of c.expect) expect(facts[e.tool]!.widget, `${c.id}: ${e.tool}`).toBe(c.widget);
  });

  it("do not give the answer away by naming a tool", () => {
    for (const c of cases) for (const t of tools) expect(c.prompt.includes(t.name), `${c.id} names ${t.name}`).toBe(false);
  });

  it("the marker passes a perfect assistant and fails a wrong view", () => {
    for (const c of cases) {
      for (const e of c.expect) expect(grade(c, [{ name: e.tool, input: example(e.args) }], facts), c.id).toMatchObject({ pass: true });
      expect(grade(c, [], facts).pass, c.id).toBe(c.expect.length === 0);
    }
    const forecast = cases.find((c) => c.id === "forecast-last-quarter")!;
    expect(grade(forecast, [{ name: "show_dashboard", input: { view: "overview" } }], facts).why).toContain("wrong arguments");
    expect(grade(forecast, [{ name: "get_sales_summary", input: { group_by: "month" } }], facts).pass).toBe(false);
  });
});
