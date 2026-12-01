// Static checks on the fixed SQL: these run without any database.
// They guard the tenant rule: every query is scoped to $1 (the caller's company).
import { describe, expect, it } from "vitest";
import { QUESTIONS, QUESTION_NAMES } from "../src/questions";

describe("the ten business questions", () => {
  it("has exactly ten", () => {
    expect(QUESTION_NAMES).toHaveLength(10);
  });

  for (const name of QUESTION_NAMES) {
    const { sql } = QUESTIONS[name];

    it(`${name}: the company id is parameter $1 and nothing is joined into the text`, () => {
      expect(sql).toContain("$1::text AS org");
      // Only $1..$4 exist, and there is no leftover template placeholder.
      expect([...new Set(sql.match(/\$\d+/g))].sort()).toEqual(["$1", "$2", "$3", "$4"]);
      expect(sql).not.toContain("${");
    });

    it(`${name}: reads only through public.* tables and only SELECTs`, () => {
      expect(sql).not.toMatch(/\b(insert|update|delete|drop|alter|create|truncate|grant)\b/i);
      expect(sql).not.toMatch(/staging\./);
    });

    it(`${name}: every table it touches is tied to org_id`, () => {
      const tables = sql.match(/\b(?:FROM|JOIN)\s+public\.\w+/g) ?? [];
      const orgConditions = sql.match(/\.org_id\s*=\s*/g) ?? [];
      expect(tables.length).toBeGreaterThan(0);
      // One org_id condition per table reference, at least.
      expect(orgConditions.length).toBeGreaterThanOrEqual(tables.length);
    });
  }
});
