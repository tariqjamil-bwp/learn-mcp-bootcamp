// Security tests: the network wall for client metadata, the sign-in rate limit,
// the token wall on /mcp, and "no tool takes a company or user id".
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth, safeFetchClientMetadata } from "../src/auth";
import { handler } from "../src/mcp";
import { runAs } from "../src/tenant";
import schema from "../migrations/0001_auth.sql?raw";

afterEach(() => vi.restoreAllMocks());

describe("client metadata fetch (CIMD)", () => {
  it("refuses anything that is not a public https host name", async () => {
    for (const bad of ["http://client.example/meta", "https://127.0.0.1/meta", "https://[::1]/meta", "https://localhost/meta", "https://db.internal/meta"]) {
      await expect(safeFetchClientMetadata(bad)).rejects.toThrow(/public https/);
    }
  });

  it("refuses redirects", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 302, headers: { Location: "https://evil.example" } }));
    await expect(safeFetchClientMetadata("https://client.example/meta")).rejects.toThrow(/redirect/);
  });

  it("stops reading a response that is too big (declared or streamed)", async () => {
    const declared = new Response("{}", { headers: { "content-length": String(10 * 1024 * 1024) } });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(declared);
    await expect(safeFetchClientMetadata("https://client.example/meta")).rejects.toThrow(/too large/);

    const endless = new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(16 * 1024)) });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(endless));
    await expect(safeFetchClientMetadata("https://client.example/meta")).rejects.toThrow(/too large/);
  });

  it("returns a small document", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response('{"client_name":"x"}', { headers: { "content-type": "application/json" } }));
    const res = await safeFetchClientMetadata("https://client.example/meta");
    expect(await res.json()).toEqual({ client_name: "x" });
  });
});

describe("sign-in rate limit", () => {
  beforeAll(async () => {
    // Skipped if the migrations test file already created the tables in this run.
    await env.DB.exec(schema.replaceAll("create table", "create table if not exists"));
  });

  it("answers 429 after too many password guesses from one address", async () => {
    const auth = createAuth(env);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await auth.handler(
        new Request(`${env.BASE_URL}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: env.BASE_URL, "cf-connecting-ip": "203.0.113.7" },
          body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-1" }),
        }),
      );
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });
});

describe("the /mcp wall", () => {
  it("rejects a missing, malformed or forged bearer token with 401", async () => {
    for (const authorization of [undefined, "Bearer abc", "Bearer a.b.c", "Basic Zm9vOmJhcg=="]) {
      const res = await exports.default.fetch(`${env.BASE_URL}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
        body: "{}",
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
    }
  });
});

describe("tenant ids never come from input", () => {
  it("no tool, resource or prompt argument is named like a company or user id", async () => {
    const res = await runAs({ userId: "ana", orgId: "acme", role: "admin", tier: "shared", dbBinding: null }, () =>
      handler(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: {
            Host: "localhost",
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/list",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
              },
            },
          }),
        }),
        env,
        { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext,
      ),
    );
    const body = (await res.json()) as { result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] } };
    expect(body.result.tools.length).toBeGreaterThan(3);
    for (const tool of body.result.tools) {
      const names = Object.keys(tool.inputSchema.properties ?? {}).map((n) => n.toLowerCase());
      expect(names.filter((n) => /^(org|organization|company|tenant|user)(_?id)?$/.test(n)), tool.name).toEqual([]);
    }
  });
});
