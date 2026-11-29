// DELIBERATELY BAD: a teaching example of how NOT to design an MCP tool.
// It is never imported or registered by the server. Compare it with
// create_note in index.ts, and read DESIGN-COMPARISON.md for why it fails.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNoteTool(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "notes", // vague: does it list, read, create or delete?
    {
      // no title, no description: the model has to guess what this is for
      inputSchema: z.object({
        action: z.string(), // free text instead of an enum, and one tool doing four jobs
        data: z.any(), // anything goes, so nothing is validated
      }),
      // no outputSchema and no annotations: the host can't tell it may delete data
    },
    async ({ action, data }) => {
      if (action === "add") {
        await kv.put(String(Date.now()), JSON.stringify(data));
        return { content: [{ type: "text", text: "ok" }] }; // "ok": no id to use next
      }
      if (action === "remove") {
        await kv.delete(String(data));
        return { content: [{ type: "text", text: "ok" }] }; // "ok" even if nothing existed
      }
      throw new Error("bad action"); // opaque error the model can't recover from
    },
  );
}
