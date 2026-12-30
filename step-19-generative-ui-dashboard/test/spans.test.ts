// The trace spans around the database. Runs in Node, where test/workers-stub.ts records every span that is opened.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("pg", () => ({
  Client: class {
    async connect() {}
    async query(text: string) {
      if (text.includes("BROKEN")) throw Object.assign(new Error("Key (email)=(buyer@example.com) already exists"), { code: "23505" });
      return { rows: [{ a: 1 }, { a: 2 }] };
    }
    async end() {}
  },
}));
import { tracing } from "cloudflare:workers";
import type { FakeSpan } from "./workers-stub";
import { forTenant } from "../src/db";
import { errorLabel } from "../src/observe";

const ACME = { orgId: "acme", tier: "shared", dbBinding: null } as const;
const stub = tracing as unknown as { _spans(): FakeSpan[]; _reset(): void };
beforeEach(() => stub._reset());

describe("database spans", () => {
  it("one for the transaction and one per statement, with row counts and no parameters", async () => {
    await forTenant(ACME, async (q) => {
      await q("SELECT * FROM customers WHERE email = $1", ["buyer@example.com"]);
      await q("INSERT INTO orders VALUES ($1)", ["secret note"]);
    });
    expect(stub._spans()).toEqual([
      { name: "db transaction", labels: { "db.system.name": "postgresql", "tenant.org_id": "acme", "tenant.tier": "shared", "db.statement_count": 2 } },
      { name: "db SELECT", labels: { "db.operation.name": "SELECT", "db.response.returned_rows": 2 } },
      { name: "db INSERT", labels: { "db.operation.name": "INSERT", "db.response.returned_rows": 2 } },
    ]);
  });

  it("a failing statement is marked with the error code, never the message", async () => {
    await expect(forTenant(ACME, (q) => q("BROKEN"))).rejects.toThrow();
    expect(stub._spans().map((s) => s.labels["error.type"])).toEqual(["23505", "23505"]);
    expect(JSON.stringify(stub._spans())).not.toContain("buyer@example.com");
  });

  it("a long import does not make thousands of spans: 25, then only a count", async () => {
    await forTenant(ACME, async (q) => { for (let i = 0; i < 100; i++) await q("SELECT 1"); });
    expect(stub._spans()).toHaveLength(1 + 25);
    expect(stub._spans()[0]!.labels["db.statement_count"]).toBe(100);
  });

  it("errorLabel lets no free text through", () => {
    expect(errorLabel({ code: "23505" })).toBe("23505");
    expect(errorLabel(new TypeError("x"))).toBe("TypeError");
    expect(errorLabel({ name: "customer bob@example.com failed" })).toBe("unknown");
    expect(errorLabel(null)).toBe("unknown");
  });
});
