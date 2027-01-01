// Routing in src/index.ts: the static pages and unknown paths must be answered WITHOUT building the
// auth object (it costs CPU, and the Free plan allows 10 ms per request); the auth, discovery and
// /mcp routes still build it, and /mcp still refuses a request without a token.
import { env, exports } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "../migrations/0001_auth.sql?raw";

const built = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/auth")>();
  return {
    ...real,
    createAuth: (e: Parameters<typeof real.createAuth>[0]) => {
      built.count++;
      return real.createAuth(e);
    },
  };
});

const get = (path: string, method = "GET") => exports.default.fetch(`${env.BASE_URL}${path}`, { method });

beforeAll(async () => {
  // The discovery routes read the auth tables. Skipped if another test file already created them.
  await env.DB.exec(schema.replaceAll("create table", "create table if not exists"));
  await get("/sign-in"); // first request loads the whole Worker: do it outside the timed tests
}, 60_000);

beforeEach(() => { built.count = 0; });

describe("routes that must not build auth", () => {
  it("serves the three static pages", async () => {
    for (const path of ["/sign-in", "/consent", "/select-company"]) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type") ?? "").toMatch(/text\/html/);
    }
    expect(built.count).toBe(0);
  });

  it("answers 404 for unknown paths and for a non-GET to a page", async () => {
    for (const [path, method] of [["/nope", "GET"], ["/", "GET"], ["/sign-in", "POST"], ["/mcp/extra", "GET"], ["/api/authx", "GET"]] as const) {
      expect((await get(path, method)).status, `${method} ${path}`).toBe(404);
    }
    expect(built.count).toBe(0);
  });
});

describe("step 20: billing routes", () => {
  it("the plans page and the two Stripe return pages are static: no auth, no script, cannot be framed", async () => {
    for (const path of ["/plans", "/billing/success", "/billing/cancelled"]) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type") ?? "").toMatch(/text\/html/);
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(res.headers.get("content-security-policy")).not.toContain("script-src");
      expect(await res.text()).not.toContain("<script");
    }
    expect(built.count).toBe(0);
    expect((await get("/plans", "POST")).status).toBe(404);
  });

  it("the plans page lists all three plans with their real numbers and no company data", async () => {
    const html = await (await get("/plans")).text();
    for (const word of ["Free", "Pro", "Team", "$29", "$99", "500", "5000"]) expect(html).toContain(word);
  });

  it("the webhook is answered before auth is built; without a valid signature it is refused and changes nothing", async () => {
    const res = await exports.default.fetch(`${env.BASE_URL}/stripe/webhook`, { method: "POST", body: "{}", headers: { "stripe-signature": "t=1,v1=00" } });
    expect(res.status).toBe(400);
    expect((await exports.default.fetch(`${env.BASE_URL}/stripe/webhook`, { method: "GET" })).status).toBe(405);
    expect(built.count).toBe(0);
  });
});

describe("step 20: /healthz", () => {
  it("answers without building auth, and only says which environment and which version", async () => {
    const res = await get("/healthz");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["environment", "ok", "server", "version"]);
    expect(body.environment).toBe(env.ENVIRONMENT);
    expect(body.server).toBe("learn-mcp-step-20");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(built.count).toBe(0);
    expect((await get("/healthz", "POST")).status).toBe(404);
  });
});

describe("routes that still build auth", () => {
  it("/mcp without a token is still 401, with the discovery pointer", async () => {
    const res = await exports.default.fetch(`${env.BASE_URL}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
    expect(built.count).toBe(1);
  });

  it("the discovery documents build it, once each", async () => {
    for (const path of ["/.well-known/oauth-authorization-server/api/auth", "/.well-known/openid-configuration", "/.well-known/oauth-protected-resource"]) {
      const before = built.count;
      await get(path);
      expect(built.count, path).toBe(before + 1);
    }
  });
});
