// Step 16: a token that is genuine (signed by OUR keys) but was issued for another server, or for no client, is refused at /mcp.
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "../src/auth";
import { ORG_CLAIM } from "../src/tenant";
import schema from "../migrations/0001_auth.sql?raw";
import tenantSchema from "../migrations/0002_tenant.sql?raw";

beforeAll(async () => {
  await env.DB.exec(schema.replaceAll("create table", "create table if not exists"));
  await env.DB.exec(tenantSchema);
}, 60_000);

const mcp = (token?: string) =>
  exports.default.fetch(`${env.BASE_URL}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });

async function sign(payload: Record<string, unknown>): Promise<string> {
  const auth = createAuth(env);
  const { token } = (await auth.api.signJWT({ body: { payload: { iss: `${env.BASE_URL}/api/auth`, sub: "u1", azp: "client-1", [ORG_CLAIM]: "org1", ...payload } } })) as { token: string };
  return token;
}

describe("token audience, issuer and expiry", () => {
  const now = Math.floor(Date.now() / 1000);

  it("a signed token for ANOTHER server is refused with 401, and the challenge points at this server", async () => {
    const token = await sign({ aud: "https://other-server.example.com/mcp", exp: now + 600 });
    const res = await mcp(token);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("a token with no audience, an expired token and a token from another issuer are refused", async () => {
    for (const payload of [
      { exp: now + 600 },
      { aud: `${env.BASE_URL}/mcp`, exp: now - 60 },
      { aud: `${env.BASE_URL}/mcp`, iss: "https://evil.example.com", exp: now + 600 },
    ]) {
      const res = await mcp(await sign(payload));
      expect(res.status, JSON.stringify(payload)).toBe(401);
    }
  });

  it("a token for this server passes the token check (it is then judged on company membership, here 403)", async () => {
    const res = await mcp(await sign({ aud: `${env.BASE_URL}/mcp`, exp: now + 600 }));
    expect(res.status).toBe(403); // genuine token, but "u1" is not a member of "org1": the second guard
  });

  it("no token and a malformed token are 401", async () => {
    expect((await mcp()).status).toBe(401);
    expect((await mcp("not.a.jwt")).status).toBe(401);
  });
});
