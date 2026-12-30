// The release rules, checked on the config file itself. Staging exists so that a bad release (or a test company)
// can never touch production data, so the two environments must not share ONE stateful resource: not a database,
// not a queue, not a Workflow name, not a Worker name. This test fails the moment someone copies a line from one
// environment into the other. Runs in Node (it reads wrangler.jsonc as text).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isDeadLetterQueue, isEventsQueue } from "../src/events";
import { isImportsDlq } from "../src/imports";

// wrangler.jsonc has comments. Strip them without touching "https://..." inside strings.
function parseJsonc(text: string): any {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i]!;
      else if (c === '"') inString = false;
    } else if (c === '"') { inString = true; out += c; }
    else if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; }
    else if (c === "/" && text[i + 1] === "*") { i += 2; while (!(text[i] === "*" && text[i + 1] === "/")) i++; i++; }
    else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const config = parseJsonc(readFileSync(new URL("../wrangler.jsonc", import.meta.url).pathname, "utf8"));
const production = config;
const staging = config.env.staging;

// Every name or id that points at a thing that holds state or traffic.
function stateful(c: any): Record<string, string[]> {
  return {
    worker: [c.name],
    address: [c.vars.BASE_URL],
    d1: c.d1_databases.flatMap((d: any) => [d.database_name, d.database_id]),
    kv: c.kv_namespaces.map((k: any) => k.id),
    hyperdrive: c.hyperdrive.map((h: any) => h.id),
    workflow: c.workflows.map((w: any) => w.name),
    queues: [...c.queues.producers.map((p: any) => p.queue), ...c.queues.consumers.flatMap((q: any) => [q.queue, q.dead_letter_queue].filter(Boolean))],
  };
}

describe("staging and production share nothing", () => {
  for (const [kind, prodNames] of Object.entries(stateful(production))) {
    it(`no ${kind} is used by both`, () => {
      const stagingNames = stateful(staging)[kind]!;
      expect(stagingNames.length, `staging has a ${kind}`).toBeGreaterThan(0);
      expect(prodNames.filter((n) => stagingNames.includes(n))).toEqual([]);
    });
  }

  it("each environment says which one it is, and staging is named as staging", () => {
    expect(production.vars.ENVIRONMENT).toBe("production");
    expect(staging.vars.ENVIRONMENT).toBe("staging");
    expect(staging.name).toBe("learn-mcp-step-18-staging");
    expect(production.name).toBe("learn-mcp-step-19");
    expect(staging.vars.BASE_URL).toContain("-staging");
  });

  it("both turn the scope check on, and neither binds a dedicated (enterprise) database", () => {
    for (const c of [production, staging]) {
      expect(c.vars.SCOPES_ENFORCED).toBe("true");
      expect(c.hyperdrive.map((h: any) => h.binding)).toEqual(["HYPERDRIVE"]);
    }
  });

  it("staging declares every binding production has (nothing is silently missing there)", () => {
    for (const key of ["vars", "version_metadata", "d1_databases", "kv_namespaces", "ai", "durable_objects", "migrations", "queues", "workflows", "hyperdrive", "observability"]) {
      expect(staging[key], `env.staging.${key}`).toBeDefined();
    }
    expect(Object.keys(staging.vars).sort()).toEqual(Object.keys(production.vars).sort());
  });

  it("no secret is written in the config", () => {
    const text = readFileSync(new URL("../wrangler.jsonc", import.meta.url).pathname, "utf8");
    expect(text).not.toMatch(/BETTER_AUTH_SECRET"\s*:/);
    expect(text).not.toMatch(/CONFIRM_SECRET"\s*:/);
    expect(text).not.toMatch(/postgres(ql)?:\/\/[^"\s]+:[^"\s@]{6,}@(?!localhost)/);
  });
});

describe("the queue handler works in every environment's queue names", () => {
  it("tells events queues, imports queues and dead-letter queues apart by the shape of the name", () => {
    for (const c of [production, staging]) {
      for (const consumer of c.queues.consumers) {
        const name: string = consumer.queue;
        expect(isEventsQueue(name), name).toBe(name.startsWith("order-events-"));
        expect(isDeadLetterQueue(name), name).toBe(name.endsWith("-dlq"));
        expect(isImportsDlq(name), name).toBe(name.endsWith("-dlq"));
      }
      // Every queue is either an events queue or an imports queue: nothing is left for the wrong handler.
      expect(c.queues.consumers.every((q: any) => q.queue.startsWith("order-events-") || q.queue.startsWith("order-imports-"))).toBe(true);
    }
  });
});
