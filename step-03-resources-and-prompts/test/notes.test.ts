// End-to-end tests for the notes tools, run inside workerd with a local KV.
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
  isError?: boolean;
  content: { type: string; text: string }[];
  // The shape depends on the tool, so each test reads the fields it needs.
  structuredContent?: Record<string, unknown>;
};

let nextId = 1;
async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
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
      id: nextId++,
      method: "tools/call",
      params: { _meta: META, name, arguments: args },
    }),
  });
  if (res.status !== 200) throw new Error(`${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { result?: ToolResult; error?: unknown };
  if (!body.result) throw new Error(`No result: ${JSON.stringify(body.error)}`);
  return body.result;
}

describe("notes tools", () => {
  it("creates, lists, reads and deletes a note", async () => {
    const created = await callTool("create_note", {
      customer: "Karachi Foods",
      text: "Called Ali, wants a price list on Friday.",
      followUpOn: "2026-12-04",
    });
    expect(created.isError).toBeUndefined();
    const id = created.structuredContent?.id as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    const listed = await callTool("list_notes", { customer: "karachi" });
    const notes = listed.structuredContent?.notes as { id: string }[];
    expect(notes.map((n) => n.id)).toContain(id);

    const got = await callTool("get_note", { id });
    expect(got.structuredContent?.text).toBe("Called Ali, wants a price list on Friday.");
    expect(got.structuredContent?.followUpOn).toBe("2026-12-04");

    const deleted = await callTool("delete_note", { id });
    expect(deleted.structuredContent).toEqual({ deleted: true, id });

    const gone = await callTool("get_note", { id });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]?.text).toContain("Call list_notes");
  });

  it("returns a recoverable error when deleting a note that doesn't exist", async () => {
    const result = await callTool("delete_note", { id: "00000000-0000-4000-8000-000000000000" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("nothing was deleted");
  });

  it("rejects input that breaks the schema", async () => {
    const badDate = await callTool("create_note", { customer: "Lahore Traders", text: "x", followUpOn: "next Friday" });
    expect(badDate.isError).toBe(true);
    const badId = await callTool("get_note", { id: "note-1" });
    expect(badId.isError).toBe(true);
  });

  it("keeps 20 concurrent creates separate (no shared state in the Worker)", async () => {
    const customers = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);
    const results = await Promise.all(customers.map((c) => callTool("create_note", { customer: c, text: `Note for ${c}` })));
    results.forEach((r, i) => {
      expect(r.structuredContent?.customer).toBe(customers[i]);
      expect(r.structuredContent?.text).toBe(`Note for ${customers[i]}`);
    });
    const ids = new Set(results.map((r) => r.structuredContent?.id));
    expect(ids.size).toBe(20);
  });
});
