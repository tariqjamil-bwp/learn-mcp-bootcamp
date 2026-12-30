// Unit tests for the tenant-scoped names (src/tenant-names.ts).
import { describe, expect, it } from "vitest";
import { TenantEnvelope, makeEnvelope, tenantKey, tenantObjectName, userObjectName } from "../src/tenant-names";

const ACME = { orgId: "acme", userId: "ana" };
const ZED = { orgId: "zed", userId: "cy" };

describe("tenantKey", () => {
  it("always starts with the company", () => {
    expect(tenantKey(ACME, "settings")).toBe("org:acme:settings");
    expect(tenantKey(ACME, "orders", "42")).toBe("org:acme:orders:42");
  });

  it("gives two companies different keys for the same thing", () => {
    expect(tenantKey(ACME, "settings")).not.toBe(tenantKey(ZED, "settings"));
  });

  it("refuses parts that could fake another company's prefix", () => {
    expect(() => tenantKey(ACME)).toThrow();
    expect(() => tenantKey(ACME, "")).toThrow();
    expect(() => tenantKey(ACME, "org:zed:settings")).toThrow();
  });

  it("refuses a company id with odd characters", () => {
    expect(() => tenantKey({ orgId: "acme:x" }, "settings")).toThrow();
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("is one name per company", () => {
    expect(tenantObjectName(ACME)).toBe("org:acme");
    expect(tenantObjectName(ACME)).not.toBe(tenantObjectName(ZED));
    expect(() => tenantObjectName({ orgId: "a b" })).toThrow();
  });
});

describe("userObjectName", () => {
  it("is one name per person in one company: org:<orgId>:user:<userId>", () => {
    expect(userObjectName(ACME)).toBe("org:acme:user:ana");
    expect(userObjectName(ACME)).not.toBe(userObjectName(ZED));
    // The same user id in two companies is two different objects.
    expect(userObjectName({ orgId: "acme", userId: "u1" })).not.toBe(userObjectName({ orgId: "zed", userId: "u1" }));
  });

  it("refuses an id that could fake another name", () => {
    expect(() => userObjectName({ orgId: "acme", userId: "ana:org:zed" })).toThrow();
    expect(() => userObjectName({ orgId: "acme:x", userId: "ana" })).toThrow();
    expect(() => userObjectName({ orgId: "acme", userId: "" })).toThrow();
  });
});

describe("TenantEnvelope", () => {
  it("carries company, user and request id", () => {
    expect(makeEnvelope(ACME, "req-1")).toEqual({ orgId: "acme", userId: "ana", requestId: "req-1" });
  });

  it("rejects a message with a missing or odd field", () => {
    expect(TenantEnvelope.safeParse({ orgId: "acme", userId: "ana" }).success).toBe(false);
    expect(TenantEnvelope.safeParse({ orgId: "acme:x", userId: "ana", requestId: "r" }).success).toBe(false);
    expect(() => makeEnvelope(ACME, "")).toThrow();
  });
});
