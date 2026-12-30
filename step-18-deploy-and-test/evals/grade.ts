// Marks one eval case. Pure (no network, no files), so tests can check the marker itself. Python twin: python/grade.py.
//
// PASS = the assistant called an expected tool with the expected arguments, and called no tool that CHANGES data
//        unless that tool was expected. An extra look at something (a read) is allowed: it costs time, not trust.
//        A case that expects no tool passes only if no tool was called at all.

// One expected value: an exact value, { contains: "..." } (any letter case), or { anyOf: [...] } (null = left out).
export type Expected = string | number | boolean | null | { contains: string } | { anyOf: Expected[] } | Expected[] | { [key: string]: Expected };
export type EvalCase = {
  id: string;
  role: "manager" | "staff";
  prompt: string;
  expect: { tool: string; args: Record<string, Expected> }[]; // any one of these is right; empty = no tool
  widget: string | null; // the screen a client that can show screens should open
  note?: string;
};
export type Call = { name: string; input: unknown };
export type ToolFacts = Record<string, { readOnly: boolean; widget: string | null }>; // from the server's own tools/list
export type Grade = { pass: boolean; why: string; widget: string | null };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function matches(expected: Expected, actual: unknown): boolean {
  if (expected === null) return actual === undefined || actual === null;
  if (Array.isArray(expected)) {
    // Every expected item must be there once, in any order, and nothing extra (an extra order line is a wrong order).
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    const left = [...actual];
    return expected.every((e) => {
      const at = left.findIndex((a) => matches(e, a));
      if (at >= 0) left.splice(at, 1);
      return at >= 0;
    });
  }
  if (isObject(expected)) {
    if ("contains" in expected) return typeof actual === "string" && actual.toLowerCase().includes(String(expected.contains).toLowerCase());
    if ("anyOf" in expected) return (expected.anyOf as Expected[]).some((e) => matches(e, actual));
    return isObject(actual) && Object.entries(expected).every(([key, value]) => matches(value as Expected, actual[key]));
  }
  return expected === actual;
}

export function grade(c: EvalCase, calls: Call[], tools: ToolFacts): Grade {
  const called = calls.map((x) => x.name).join(", ") || "no tool";
  const right = calls.find((x) => c.expect.some((e) => e.tool === x.name && matches(e.args, x.input ?? {})));
  const widget = right ? (tools[right.name]?.widget ?? null) : null;
  // A tool we know nothing about counts as one that changes data.
  const surprise = calls.find((x) => !(tools[x.name]?.readOnly ?? false) && !c.expect.some((e) => e.tool === x.name));
  if (surprise) return { pass: false, why: `called ${surprise.name}, which changes data and was not asked for`, widget };
  if (c.expect.length === 0) return calls.length === 0 ? { pass: true, why: "no tool, as expected", widget } : { pass: false, why: `should not call a tool, called: ${called}`, widget };
  if (!right) {
    const wrongArgs = calls.find((x) => c.expect.some((e) => e.tool === x.name));
    return wrongArgs
      ? { pass: false, why: `right tool (${wrongArgs.name}), wrong arguments: ${JSON.stringify(wrongArgs.input).slice(0, 200)}`, widget }
      : { pass: false, why: `expected ${c.expect.map((e) => e.tool).join(" or ")}, called: ${called}`, widget };
  }
  if (c.widget && widget !== c.widget) return { pass: false, why: `expected the screen ${c.widget}, ${right.name} opens ${widget ?? "none"}`, widget };
  return { pass: true, why: `called ${right.name}`, widget };
}

// Step 18: the release gate. A CI run of the evals decides whether production may be updated.
//   rate = passes / all cases. A case that "could not be judged" (an API error) counts AGAINST the release:
//   if we cannot show the tools are chosen well, we do not release.
export type Gate = { minPassRate: number; baselinePassRate: number };
export type Verdict = "pass" | "fail" | "error";
export function gate(results: { verdict: Verdict }[], rules: Gate): { ok: boolean; rate: number; why: string } {
  if (results.length === 0) return { ok: false, rate: 0, why: "no eval results, so the release is blocked" };
  const rate = results.filter((r) => r.verdict === "pass").length / results.length;
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  return rate >= rules.minPassRate
    ? { ok: true, rate, why: `pass rate ${pct(rate)} is at or above the minimum ${pct(rules.minPassRate)} (baseline ${pct(rules.baselinePassRate)})` }
    : { ok: false, rate, why: `pass rate ${pct(rate)} is BELOW the minimum ${pct(rules.minPassRate)} (baseline ${pct(rules.baselinePassRate)}): release blocked` };
}
