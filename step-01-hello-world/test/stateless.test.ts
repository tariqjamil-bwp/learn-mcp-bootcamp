// Proves the server keeps no state between requests: 20 greet calls sent at
// the same time must each get back their own name, never someone else's.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The 2026-07-28 spec sends protocol details with every request (no initialize
// handshake), in the body's _meta and mirrored in headers.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};

type ToolResult = {
  result?: { content: { type: string; text: string }[]; structuredContent?: { greeting: string } };
};

async function callTool(id: number, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const res = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // In-process calls carry no Host header, and the handler rejects requests without one.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { _meta: META, name, arguments: args },
    }),
  });
  if (res.status !== 200) throw new Error(`${res.status}: ${await res.text()}`);
  return (await res.json()) as ToolResult;
}

describe("stateless server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);
    const results = await Promise.all(names.map((name, i) => callTool(i + 1, "greet", { name })));
    results.forEach((body, i) => {
      expect(body.result?.structuredContent?.greeting).toBe(`Hello, ${names[i]}! Welcome to Stockroom.`);
    });
  });

  it("returns a clear, recoverable error for an unknown timezone", async () => {
    const body = (await callTool(99, "get_time", { timezone: "Mars/Base" })) as {
      result?: { isError?: boolean; content: { text: string }[] };
    };
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content[0]?.text).toContain("not a valid IANA timezone");
  });
});
