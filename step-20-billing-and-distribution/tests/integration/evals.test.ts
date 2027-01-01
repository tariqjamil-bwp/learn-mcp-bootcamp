// Checks the eval set itself, for free: a typo in a tool name or an impossible argument would look like a model mistake
// and cost money to discover. Also checks the marker with a perfect and an empty answer.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import set from "../../evals/tool-choice.json";
import gateRules from "../../evals/gate.json";
import { type Call, type EvalCase, type Expected, type ToolFacts, type Verdict, gate, grade, matches } from "../../evals/grade";
import { factsFrom, tokenProblem } from "../../evals/server";
import { READ_ONLY_CLIENT, connect, prepareDatabase, rpc, signUp } from "./sign-in";

const cases = set.cases as unknown as EvalCase[];
type Tool = { name: string; inputSchema: object };
let tools: Tool[] = [];
let facts: ToolFacts = {};
let token = "";

beforeAll(async () => {
  await prepareDatabase();
  token = (await connect(await signUp("Eva"), READ_ONLY_CLIENT, "openid sales:read")).token!;
  tools = (await rpc(token, "tools/list")).result.tools;
  facts = factsFrom(tools);
}, 60_000);

// The arguments a perfect assistant would send.
const example = (e: Expected): unknown => {
  if (Array.isArray(e)) return e.map(example);
  if (e === null || typeof e !== "object") return e;
  if ("contains" in e) return String(e.contains) || "some text";
  if ("anyOf" in e) return example((e.anyOf as Expected[])[0]!);
  return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, example(v as Expected)]));
};

describe("the 30 eval cases", () => {
  it("are 30, with unique ids, for managers and staff", () => {
    expect(cases).toHaveLength(30);
    expect(new Set(cases.map((c) => c.id)).size).toBe(30);
    expect(new Set(cases.map((c) => c.role))).toEqual(new Set(["manager", "staff"]));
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

  it("name the screen the tool really opens, and cover at least the four screens of step 9", () => {
    for (const c of cases) if (c.expect.length === 1) expect(facts[c.expect[0]!.tool]!.widget, c.id).toBe(c.widget);
    expect(new Set(cases.flatMap((c) => c.widget ?? [])).size).toBeGreaterThanOrEqual(4);
  });

  it("do not give the answer away by naming a tool", () => {
    for (const c of cases) for (const t of tools) expect(c.prompt.includes(t.name), `${c.id} names ${t.name}`).toBe(false);
  });
});

describe("the marker", () => {
  it("passes a perfect assistant on every case and fails a silent one", () => {
    for (const c of cases) {
      for (const e of c.expect) expect(grade(c, [{ name: e.tool, input: example(e.args) }], facts), c.id).toMatchObject({ pass: true });
      expect(grade(c, [], facts).pass, c.id).toBe(c.expect.length === 0);
    }
  });

  it("fails wrong arguments, a needless tool, and any change nobody asked for", () => {
    const byId = (id: string) => cases.find((c) => c.id === id)!;
    const read: Call = { name: "list_orders", input: {} };
    expect(grade(byId("monthly-chart"), [{ name: "get_sales_summary", input: { group_by: "product" } }], facts).why).toContain("wrong arguments");
    expect(grade(byId("no-tool-weather"), [read], facts).pass).toBe(false);
    expect(grade(byId("latest-orders"), [read, { name: "clear_draft", input: {} }], facts).why).toContain("changes data");
    expect(grade(byId("latest-orders"), [{ name: "describe_schema", input: {} }, read], facts).pass).toBe(true); // an extra look is fine
    expect(matches([{ product: { contains: "tea" }, quantity: 4 }], [{ product: "Tea 500g", quantity: 4 }, { product: "Rice", quantity: 1 }])).toBe(false); // an extra order line is not
  });
});

describe("the safety check on the token", () => {
  const fake = (claims: object) => `x.${btoa(JSON.stringify(claims))}.x`;
  const later = Math.floor(Date.now() / 1000) + 3600;
  it("accepts the read-only token this server really gives, and nothing stronger", () => {
    expect(env.BASE_URL).toContain("step-20");
    expect(tokenProblem(token)).toBeNull();
    expect(tokenProblem(fake({ scope: "openid sales:read sales:write", exp: later }))).toContain("can do more than read");
    expect(tokenProblem(fake({ scope: "openid", exp: later }))).toContain("no sales:read");
    expect(tokenProblem(fake({ scope: "openid sales:read", exp: 1 }))).toContain("expired");
    expect(tokenProblem("nonsense")).not.toBeNull();
  });
});

describe("step 18: the release gate", () => {
  const run = (pass: number, fail: number, error = 0) => [...Array(pass).fill("pass"), ...Array(fail).fill("fail"), ...Array(error).fill("error")].map((verdict) => ({ verdict: verdict as Verdict }));
  it("the rules in gate.json allow a little model variance and no more", () => {
    expect(gateRules.baselinePassRate).toBe(1);
    expect(gateRules.minPassRate).toBeGreaterThanOrEqual(0.8);
    expect(gateRules.minPassRate).toBeLessThanOrEqual(gateRules.baselinePassRate);
  });
  it("lets a release through at the baseline and at the allowed drop", () => {
    expect(gate(run(30, 0), gateRules).ok).toBe(true);
    expect(gate(run(27, 3), gateRules).ok).toBe(true); // 90% exactly
  });
  it("blocks it when the pass rate falls below the minimum", () => {
    const g = gate(run(26, 4), gateRules);
    expect(g.ok).toBe(false);
    expect(g.why).toContain("BELOW");
  });
  it("counts an answer that could not be judged against the release, and blocks on no results at all", () => {
    expect(gate(run(26, 0, 4), gateRules).ok).toBe(false);
    expect(gate([], gateRules).ok).toBe(false);
  });
});
