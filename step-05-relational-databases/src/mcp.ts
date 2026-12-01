// Step 05: Stockroom sales data in Neon Postgres, behind three read-only tools.
// (Steps 02 to 04 stored notes in Workers KV. That store, and its tools, are gone.)
//
// Same two lifetimes as step 01:
// - `handler` is created once, when the Worker starts.
// - `createServer` runs on EVERY request and builds a fresh McpServer.
// Data lives in Neon, never in the Worker's memory.
//
// Tenant rule: no tool takes a company or user id as input. Every tool asks
// `currentIdentity()` (identity.ts), which comes from the verified sign-in token.
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { currentIdentity } from "./identity";
import { QUESTIONS, QUESTION_NAMES } from "./questions";
import { COMPARE_TOPICS, answerQuestion, compareDesigns, describeDifferences, describeSchema } from "./sales";

// A tool error the model can act on: what went wrong, and what to do next.
function toolError(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

// The database failed (Neon down, a bug in our SQL...). The details go to the log; the
// model and the user get a short, safe message.
function databaseError(error: unknown) {
  console.error("database error", error);
  return toolError("The sales database could not answer just now. Try again in a moment.");
}

// Rows as a simple text table, so the model can read them even if it ignores structuredContent.
function rowsText(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "(no rows)";
  const cols = Object.keys(rows[0]!);
  return [cols.join(" | "), ...rows.map((r) => cols.map((c) => String(r[c] ?? "")).join(" | "))].join("\n");
}

const rowSchema = z.record(z.string(), z.unknown());
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function createServer(): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-05", title: "Stockroom Sales", version: "1.0.0" },
    {
      // Sent to the client once per connection, so the model knows what this server is for.
      instructions:
        "Stockroom Sales holds the signed-in user's company sales data: customers, products, categories, orders and order lines. " +
        "It is the only source for questions about that company's sales, revenue, best customers or products. " +
        "Use describe_schema to explain how the data is organised, answer_business_question for any sales question, " +
        "and compare_designs to show why the original flat spreadsheet was a problem. " +
        "All tools are read-only. Do not guess figures: call a tool and report what it returns.",
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Stockroom Sales: explain how the company's sales database is organised: its tables, columns, primary keys and foreign keys, " +
        "and how many rows the user's company has in each table. " +
        "Use when the user asks what data exists, how the database is designed, what the tables or keys are, or about normal forms (1NF, 2NF, 3NF). " +
        "Read-only. Takes no input.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(z.string()),
        columns: z.array(rowSchema),
        constraints: z.array(rowSchema),
        rowCounts: z.array(rowSchema),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const { orgId } = currentIdentity();
        const schema = await describeSchema(orgId);
        const text =
          `Tables: ${schema.tables.join(", ")}.\n` +
          "Every table has an org_id (the company) that is part of every primary key and foreign key.\n\n" +
          `Columns:\n${rowsText(schema.columns)}\n\nKeys:\n${rowsText(schema.constraints)}\n\nYour company's row counts:\n${rowsText(schema.rowCounts)}`;
        return { content: [{ type: "text" as const, text }], structuredContent: schema };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Stockroom Sales: answer a sales question for the user's company from its database. Pick ONE named question: " +
        QUESTION_NAMES.map((n) => `${n} (${QUESTIONS[n].description})`).join("; ") +
        ". Use for questions such as 'who bought the most last month?', 'top products', 'revenue by month', 'which customers stopped ordering?'. " +
        "Optional `from` and `to` (YYYY-MM-DD) limit the dates; `limit` sets how many rows for ranked questions. " +
        "If no named question fits, say so instead of guessing. Read-only.",
      inputSchema: z.object({
        question: z.enum(QUESTION_NAMES).describe("Which named question to run."),
        from: z.iso.date().optional().describe("Only orders on or after this date, YYYY-MM-DD, for example '2026-10-01'."),
        to: z.iso.date().optional().describe("Only orders on or before this date, YYYY-MM-DD, for example '2026-10-31'."),
        limit: z.number().int().min(1).max(20).default(5).describe("How many rows for ranked questions, 1 to 20. Default 5."),
      }),
      outputSchema: z.object({ question: z.string(), rowCount: z.number().int(), rows: z.array(rowSchema) }),
      annotations: READ_ONLY,
    },
    async ({ question, from, to, limit }) => {
      if (from && to && from > to) return toolError("`from` is after `to`. Swap them or leave one out, then try again.");
      try {
        const { orgId } = currentIdentity();
        const rows = await answerQuestion(orgId, question, { from, to, limit });
        const text = `${QUESTIONS[question].title}${from || to ? ` (${from ?? "start"} to ${to ?? "now"})` : ""}:\n${rowsText(rows)}`;
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { question, rowCount: rows.length, rows },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the normalized tables",
      description:
        "Stockroom Sales: run the SAME question on the original flat spreadsheet and on the normalized tables, and list where they disagree. " +
        "Use when the user asks why the spreadsheet was a problem, why a customer had two cities, why a product had two prices, " +
        "or what normalization fixed. Topics: total_revenue (should match), revenue_by_city (differs because a customer moved), " +
        "product_prices (flat has two prices, normalized has one catalogue price). " +
        "The flat side is a shared, made-up sample spreadsheet; the normalized side is the user's own company. Read-only.",
      inputSchema: z.object({ topic: z.enum(COMPARE_TOPICS).describe("Which question to run on both designs.") }),
      outputSchema: z.object({
        topic: z.string(),
        flat: z.array(rowSchema),
        normalized: z.array(rowSchema),
        differences: z.array(z.string()),
      }),
      annotations: READ_ONLY,
    },
    async ({ topic }) => {
      try {
        const { orgId } = currentIdentity();
        const result = await compareDesigns(orgId, topic);
        const differences = describeDifferences(result);
        const text =
          `Topic: ${topic}\n\nFlat spreadsheet:\n${rowsText(result.flat)}\n\nNormalized tables:\n${rowsText(result.normalized)}\n\nDifferences:\n` +
          differences.map((d) => `- ${d}`).join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { topic, flat: result.flat, normalized: result.normalized, differences },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's own company and their roles (admin or member). Admin only. " +
        "Use when an admin asks who is in their company, who has access, or what role someone has. " +
        "Returns each person's id, name, email and role. Members get a Forbidden error.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({ id: z.string(), name: z.string(), email: z.string(), role: z.string() })),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      // The role was read from the member table for this very request (identity.ts).
      const { orgId, role } = currentIdentity();
      if (role !== "admin") return toolError("Forbidden: admin role required.");
      // The company comes from the identity, never from input, so only own-company people appear.
      const { results } = await env.DB.prepare(
        'SELECT u."id" AS id, u."name" AS name, u."email" AS email, m."role" AS role ' +
          'FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE m."organizationId" = ? ORDER BY m."createdAt"',
      )
        .bind(orgId)
        .all<{ id: string; name: string; email: string; role: string }>();
      return {
        content: [
          { type: "text", text: `${results.length} member(s):\n` + results.map((m) => `- ${m.name} <${m.email}> · ${m.role}`).join("\n") },
        ],
        structuredContent: { members: results },
      };
    },
  );

  return server;
}

// Created once per Worker instance; it calls createServer for each request to /mcp.
// Exported so index.ts can put the sign-in check in front of it (and tests can call it directly).
export const handler = createMcpHandler(createServer, { route: "/mcp" });
