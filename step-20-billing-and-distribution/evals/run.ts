// The tool-choice eval: does Claude pick the right Stockroom tool, with the right arguments, for a real request?
//   npm run evals -- --dry-run          checks the files, the token and the server. Free.
//   npm run evals -- --only id1,id2     runs just those cases (costs a little)
//   npm run evals                       runs all 30 (costs more: see evals/README.md)
//   npm run evals -- --gate             as above, and the exit code follows evals/gate.json (used by CI before production)
//
// How it works: each prompt goes to the Claude API with our LIVE server attached (the "MCP connector"). Anthropic's side
// lists our tools, Claude picks one, and Anthropic calls our server. We only read which tool was called.
// SAFETY: the token can only read. A write tool that Claude picks is refused by the server's scope check, so the
// choice is measured and nothing changes.
import Anthropic from "@anthropic-ai/sdk";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type Call, type EvalCase, type Gate, gate, grade } from "./grade.ts";
import { SERVER, listTools, tokenProblem } from "./server.ts";

const flag = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : (process.argv[at + 1] ?? ""); };
const MODEL = flag("--model") ?? process.env.EVAL_MODEL ?? "claude-opus-5-6";
const AT_ONCE = 3;
// Dollars per million tokens: [new input, input written to the cache, input read from the cache, output]. December 2026.
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-6": [4, 5, 0.2, 20],
  "claude-sonnet-5-6": [2, 2.5, 0.1, 10],
  "claude-haiku-5-5": [0.1, 0.125, 0.01, 0.5],
};

// Step 19: `--set dashboard-intents` runs the 20 dashboard prompts (evals/dashboard-intents.json). The default is the 30 of step 17.
const SET = flag("--set") ?? "tool-choice";
const { today, cases } = JSON.parse(readFileSync(`evals/${SET}.json`, "utf8")) as { today: string; cases: EvalCase[] };
const only = flag("--only")?.split(",");
const chosen = only ? cases.filter((c) => only.includes(c.id)) : cases;
const stop = (message: string): never => { console.error(message); process.exit(2); };
if (only && chosen.length !== only.length) stop(`Unknown case id. The ids are: ${cases.map((c) => c.id).join(", ")}`);

const token = process.env.EVAL_MCP_TOKEN ?? "";
if (!token) stop("No EVAL_MCP_TOKEN. Run: npm run evals:token");
const problem = tokenProblem(token);
if (problem) stop(problem);
const tools = await listTools(token);
const missing = cases.flatMap((c) => c.expect).filter((e) => !tools[e.tool]);
if (missing.length > 0) stop(`The live server has no tool called: ${missing.map((e) => e.tool).join(", ")}`);
console.log(`${SERVER} has ${Object.keys(tools).length} tools. ${chosen.length} cases, model ${MODEL}.`);
if (process.argv.includes("--dry-run")) { console.log("Dry run: nothing was sent to the Claude API."); process.exit(0); }
if (!process.env.ANTHROPIC_API_KEY) stop("No ANTHROPIC_API_KEY. Put it in .dev.vars (git-ignored), never in a file you commit.");

const client = new Anthropic();
type Result = { id: string; role: string; verdict: "pass" | "fail" | "error"; expected: string; called: Call[]; widget: string | null; why: string; seconds: number; cost: number | null };

async function runCase(c: EvalCase): Promise<Result> {
  const started = Date.now();
  const base = { id: c.id, role: c.role, expected: c.expect.map((e) => e.tool).join(" or ") || "no tool" };
  const seconds = () => Math.round((Date.now() - started) / 100) / 10;
  try {
    const message = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 8000,
      betas: ["mcp-client-2025-11-20"],
      output_config: { effort: "medium" },
      // The same short setting every time. It must not hint at tool names: the descriptions have to do that work.
      system: `You are the assistant inside a company chat app. Today is ${today}. The person writing to you is a sales ${c.role === "manager" ? "manager and an admin" : "team member"}.`,
      mcp_servers: [{ type: "url", name: "stockroom", url: `${SERVER}/mcp`, authorization_token: token }],
      // cache_control: the 28 tool descriptions are the same in every request, so they are paid in full only once.
      tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: c.prompt }],
    });
    const called = message.content.flatMap((b) => (b.type === "mcp_tool_use" ? [{ name: b.name, input: b.input }] : []));
    const price = PRICES[MODEL];
    const u = message.usage;
    const cost = price ? (u.input_tokens * price[0] + (u.cache_creation_input_tokens ?? 0) * price[1] + (u.cache_read_input_tokens ?? 0) * price[2] + u.output_tokens * price[3]) / 1e6 : null;
    // An answer that was cut off or declined says nothing about our descriptions: that is an error, not a fail.
    if (message.stop_reason !== "end_turn" && message.stop_reason !== "pause_turn") return { ...base, verdict: "error", called, widget: null, why: `stopped: ${message.stop_reason}`, seconds: seconds(), cost };
    const g = grade(c, called, tools);
    return { ...base, verdict: g.pass ? "pass" : "fail", called, widget: g.widget, why: g.why, seconds: seconds(), cost };
  } catch (error) {
    // The status and message only: the full error object holds the request, and with it the token.
    const why = error instanceof Anthropic.APIError ? `API ${error.status}: ${error.message.slice(0, 200)}` : (error as Error).message.slice(0, 200);
    return { ...base, verdict: "error", called: [], widget: null, why: why.replaceAll(token, "[token]"), seconds: seconds(), cost: null };
  }
}

const results: Result[] = [];
const show = (r: Result) => { results.push(r); console.log(`${r.verdict.toUpperCase().padEnd(5)} ${r.id.padEnd(22)} ${r.why}`); };
// The first case runs alone: it fills the cache that the others then read.
show(await runCase(chosen[0]!));
if (results[0]!.verdict === "error" && chosen.length > 1) stop("The first case could not run, so the rest were not started.");
const queue = chosen.slice(1);
await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let c = queue.shift(); c; c = queue.shift()) show(await runCase(c)); }));
results.sort((a, b) => cases.findIndex((c) => c.id === a.id) - cases.findIndex((c) => c.id === b.id));

const count = (v: Result["verdict"]) => results.filter((r) => r.verdict === v).length;
const total = results.reduce((sum, r) => sum + (r.cost ?? 0), 0);
const summary = `${count("pass")} of ${results.length} passed, ${count("fail")} failed, ${count("error")} could not be judged. Cost about $${total.toFixed(3)}.`;
const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");
const when = new Date().toISOString();
const table = [
  `# Automated tool-choice results`, "", `- Run: ${when}`, `- Model: \`${MODEL}\`, effort medium`, `- Server: ${SERVER}/mcp, read-only token`, `- Result: ${summary}`, "",
  "| Case | Role | Expected | Called | Screen | Result | Why |", "| --- | --- | --- | --- | --- | --- | --- |",
  ...results.map((r) => `| ${r.id} | ${r.role} | ${r.expected} | ${r.called.map((x) => x.name).join(", ") || "no tool"} | ${r.widget?.split("/").pop() ?? "none"} | ${r.verdict} | ${cell(r.why)} |`), "",
].join("\n");
// A partial run gets its own file, so it can never be mistaken for the full result.
const name = only ? "partial" : SET === "tool-choice" ? `automated-${MODEL}` : `${SET}-${MODEL}`;
mkdirSync("evals/results", { recursive: true });
writeFileSync(`evals/results/${name}.md`, table);
writeFileSync(`evals/results/${name}.json`, `${JSON.stringify({ when, model: MODEL, server: SERVER, summary, results }, null, 2)}\n`);
console.log(`\n${summary}\nSaved evals/results/${name}.md`);
// Step 18: with --gate the exit code follows evals/gate.json (a small allowed drop for model variance),
// so CI blocks the production release only when the pass rate really fell. Without it: any miss is a failure, as in step 17.
if (process.argv.includes("--gate")) {
  const rules = JSON.parse(readFileSync("evals/gate.json", "utf8")) as Gate;
  const verdict = gate(results, rules);
  console.log(`GATE ${verdict.ok ? "PASSED" : "FAILED"}: ${verdict.why}`);
  process.exitCode = verdict.ok ? 0 : 1;
} else {
  process.exitCode = count("fail") + count("error") > 0 ? 1 : 0;
}
