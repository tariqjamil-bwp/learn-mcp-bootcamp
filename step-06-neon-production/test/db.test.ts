// Tests the real forTenant (src/db.ts) with a fake `pg` client that records what it is sent.
import { beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => [] as string[]);
vi.mock("pg", () => ({
  Client: class {
    async connect() { log.push("connect"); }
    async query(text: string, params: unknown[] = []) { log.push([text, ...params].join(" <- ")); return { rows: [{ ok: 1 }] }; }
    async end() { log.push("end"); }
  },
}));
import { forTenant } from "../src/db";

const SET_COMPANY = "SELECT set_config('app.tenant_id', $1, true) <- acme";

beforeEach(() => { log.length = 0; });

describe("forTenant", () => {
  it("sets the company inside the transaction, before any other query, then commits", async () => {
    expect(await forTenant("acme", (q) => q("SELECT 1"))).toEqual([{ ok: 1 }]);
    expect(log).toEqual(["connect", "BEGIN", SET_COMPANY, "SELECT 1", "COMMIT", "end"]);
  });

  it("rolls back when a later step fails, never commits, and still closes the connection", async () => {
    const failing = forTenant("acme", async (q) => {
      await q("INSERT 1");
      throw new Error("line 3 failed");
    });
    await expect(failing).rejects.toThrow("line 3 failed");
    expect(log).toEqual(["connect", "BEGIN", SET_COMPANY, "INSERT 1", "ROLLBACK", "end"]);
  });

  it("refuses to run without a company, before opening a connection", async () => {
    await expect(forTenant("", (q) => q("SELECT 1"))).rejects.toThrow();
    expect(log).toEqual([]);
  });
});
