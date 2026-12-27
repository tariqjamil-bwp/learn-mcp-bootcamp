// Password hashing used by Better Auth (src/password.ts).
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/password";

describe("password hashing", () => {
  it("accepts the right password (round trip)", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash.startsWith("pbkdf2$100000$")).toBe(true);
    expect(await verifyPassword({ hash, password: "correct horse battery staple" })).toBe(true);
  });

  it("rejects a wrong password", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(await verifyPassword({ hash, password: "wrong" })).toBe(false);
  });

  it("rejects malformed hashes instead of throwing", async () => {
    for (const hash of ["", "nonsense", "pbkdf2$100000$onlysalt", "pbkdf2$abc$AAAA$AAAA", "scrypt$1$AAAA$AAAA", "pbkdf2$100000$!!!$!!!"]) {
      expect(await verifyPassword({ hash, password: "x" })).toBe(false);
    }
  });

  it("rejects a hash that asks for more iterations than we allow", async () => {
    expect(await verifyPassword({ hash: "pbkdf2$999999999$AAAA$AAAA", password: "x" })).toBe(false);
  });

  it("gives a different hash each time for the same password (random salt)", async () => {
    const a = await hashPassword("same password");
    const b = await hashPassword("same password");
    expect(a).not.toBe(b);
  });
});
