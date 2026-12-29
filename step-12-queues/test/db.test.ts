// Tests the real forTenant (src/db.ts) with a fake `pg` client that records what it is sent.
import { beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => [] as string[]);
vi.mock("pg", () => ({
  Client: class {
    constructor(config: { connectionString?: string }) { log.push(`new ${config.connectionString}`); }
    async connect() { log.push("connect"); }
    async query(text: string, params: unknown[] = []) { log.push([text, ...params].join(" <- ")); return { rows: [{ ok: 1 }] }; }
    async end() { log.push("end"); }
  },
}));
import { connectionFor, forTenant } from "../src/db";

const ACME = { orgId: "acme", tier: "shared", dbBinding: null } as const;

const SET_COMPANY = "SELECT set_config('app.tenant_id', $1, true) <- acme";

beforeEach(() => { log.length = 0; });

describe("forTenant", () => {
  it("sets the company inside the transaction, before any other query, then commits", async () => {
    expect(await forTenant(ACME, (q) => q("SELECT 1"))).toEqual([{ ok: 1 }]);
    expect(log).toEqual([expect.stringMatching(/^new /), "connect", "BEGIN", SET_COMPANY, "SELECT 1", "COMMIT", "end"]);
  });

  it("rolls back when a later step fails, never commits, and still closes the connection", async () => {
    const failing = forTenant(ACME, async (q) => {
      await q("INSERT 1");
      throw new Error("line 3 failed");
    });
    await expect(failing).rejects.toThrow("line 3 failed");
    expect(log).toEqual([expect.stringMatching(/^new /), "connect", "BEGIN", SET_COMPANY, "INSERT 1", "ROLLBACK", "end"]);
  });

  it("refuses to run without a company, before opening a connection", async () => {
    await expect(forTenant({ ...ACME, orgId: "" }, (q) => q("SELECT 1"))).rejects.toThrow();
    expect(log).toEqual([]);
  });
});

// The tenant router. Fake bindings stand in for the real Hyperdrive configs.
const BINDINGS = {
  HYPERDRIVE: { connectionString: "postgres://shared" },
  HYPERDRIVE_BIG: { connectionString: "postgres://big" },
  OTHER_THING: { connectionString: "postgres://not-allowed" },
};

describe("connectionFor (the tenant router)", () => {
  it("sends a shared company to the shared database", () => {
    expect(connectionFor(ACME, BINDINGS)).toBe("postgres://shared");
  });

  it("sends a dedicated company to its own database", () => {
    expect(connectionFor({ orgId: "big", tier: "dedicated", dbBinding: "HYPERDRIVE_BIG" }, BINDINGS)).toBe("postgres://big");
  });

  it("never falls back to the shared database for a dedicated company", () => {
    const dedicated = (dbBinding: string | null) => ({ orgId: "big", tier: "dedicated", dbBinding }) as const;
    expect(() => connectionFor(dedicated(null), BINDINGS)).toThrow(/not set up/);
    expect(() => connectionFor(dedicated("HYPERDRIVE_MISSING"), BINDINGS)).toThrow(/not set up/);
    expect(() => connectionFor(dedicated("HYPERDRIVE"), BINDINGS)).toThrow(/not set up/); // the shared one is not a dedicated name
    expect(() => connectionFor(dedicated("OTHER_THING"), BINDINGS)).toThrow(/not set up/);
  });

  it("refuses an unknown tier", () => {
    expect(() => connectionFor({ orgId: "x", tier: "platinum", dbBinding: null } as never, BINDINGS)).toThrow(/not set up/);
  });
});
