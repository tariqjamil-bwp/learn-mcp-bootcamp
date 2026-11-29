// Step 01: a minimal remote MCP server on Cloudflare Workers.
//
// Two lifetimes matter here:
// - `handler` is created once, when the Worker starts (module scope).
// - `createServer` runs on EVERY request and builds a fresh McpServer,
//   so nothing about one request can leak into another (book lesson 17.4).
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a short, friendly greeting for one person. Use when the user asks to say hello to someone by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The person's name, for example 'Ayesha'."),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      // Text for the model to read, plus structured data that matches outputSchema.
      return { content: [{ type: "text", text: greeting }], structuredContent: { greeting } };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in one IANA timezone (for example 'Asia/Karachi' or 'Europe/London'). Defaults to UTC when no timezone is given.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe("An IANA timezone name such as 'Asia/Karachi'. Leave out for UTC."),
      }),
      outputSchema: z.object({ timezone: z.string(), iso: z.string(), local: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();
      let local: string;
      try {
        local = new Intl.DateTimeFormat("en-GB", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // An unknown timezone is the caller's mistake: say so clearly so the model can retry.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${tz}" is not a valid IANA timezone. Try a name like "Asia/Karachi" or "UTC".`,
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: `It is ${local} (${tz}).` }],
        structuredContent: { timezone: tz, iso: now.toISOString(), local },
      };
    },
  );

  return server;
}

// Created once per Worker instance; it calls createServer for each request to /mcp.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
