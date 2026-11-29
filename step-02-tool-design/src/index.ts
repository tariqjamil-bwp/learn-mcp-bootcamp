// Step 02: account notes for Stockroom's sales reps, stored in Workers KV.
//
// Same two lifetimes as step 01:
// - `handler` is created once, when the Worker starts.
// - `createServer` runs on EVERY request and builds a fresh McpServer.
// Notes live in KV, never in the Worker's memory: an isolate can be stopped or
// copied to another data centre at any time, so memory would lose or split them.
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  NoteNotFoundError,
  createNote,
  deleteNote,
  getNote,
  listNotes,
  NoteSchema,
  NoteSummarySchema,
} from "./notes";

// Shared input rules, so every tool describes a field the same way.
const noteId = z.uuid().describe("The note's id, as returned by list_notes or create_note.");
const customer = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .describe("The customer (company) the note is about, for example 'Karachi Foods'.");

// A tool error the model can act on: what went wrong, and what to do next.
function toolError(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

function createServer(): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-02", title: "Stockroom Notes", version: "1.0.0" },
    {
      // Sent to the client once per connection. It tells the model this server is
      // where the user's customer notes live, so it uses these tools without being told.
      instructions:
        "Stockroom Notes is the user's CRM for sales notes about their customers (companies): calls, meetings, orders, payments, promises and follow-ups. " +
        "It is the only place these notes are stored. " +
        "Whenever the user asks to note, log, record or remember something about a customer, use create_note. " +
        "Whenever they ask what they wrote, what notes they have, or about a customer's history, use list_notes and get_note. " +
        "Whenever they ask to delete or remove a note, use list_notes to find it and then delete_note. " +
        "Do not use your own memory or other tools for these notes.",
    },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "Stockroom Notes: the user's own saved notes about customers, calls, follow-ups and promises (their sales CRM notes). " +
        "This is the ONLY place those notes exist, so always call this tool, not memory or past chats, when the user asks to " +
        "show, list, check, review or find their notes, asks 'what did I write/note about <customer>', 'what follow-ups do I have', " +
        "or refers to 'my notes' or 'the note'. Returns summaries newest first (id, customer, first line, follow-up date). " +
        "Call get_note for the full text, and use the id from here for get_note or delete_note.",
      inputSchema: z.object({
        customer: customer
          .optional()
          .describe("Only return notes whose customer name contains this text (case-insensitive). Leave out for all notes."),
        limit: z.number().int().min(1).max(50).default(20).describe("How many notes to return, 1 to 50. Default 20."),
      }),
      outputSchema: z.object({ notes: z.array(NoteSummarySchema), total: z.number().int() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ customer, limit }) => {
      const { notes, total } = await listNotes(env.NOTES, { customer, limit });
      const text =
        notes.length === 0
          ? customer
            ? `No notes found for a customer matching "${customer}".`
            : "There are no notes yet. Use create_note to add one."
          : `Found ${total} note(s)${customer ? ` for "${customer}"` : ""}; showing ${notes.length}:\n` +
            notes.map((n) => `- ${n.id} · ${n.customer} · ${n.preview}`).join("\n");
      return { content: [{ type: "text", text }], structuredContent: { notes, total } };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get one note",
      description:
        "Stockroom Notes: read the full text of one saved customer note by its id. " +
        "Use after list_notes whenever the user wants the details of a note, for example 'show me the full note about Karachi Foods' " +
        "or 'what exactly did I write?'.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: NoteSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(env.NOTES, id);
      if (!note) return toolError(`No note has id ${id}. Call list_notes to see the notes that exist and their ids.`);
      const due = note.followUpOn ? `\nFollow up on: ${note.followUpOn}` : "";
      return {
        content: [{ type: "text", text: `Note for ${note.customer} (${note.createdAt}):\n${note.text}${due}` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create an account note",
      description:
        "Stockroom Notes: save a note about a customer so the user can find it later. " +
        "ALWAYS call this tool (do not just reply, and do not use memory) whenever the user says 'note that', 'make a note', " +
        "'log', 'record', 'save', 'remember' or 'jot down' anything about a customer, a call, a meeting, an order, a payment or a promise, " +
        "for example 'Note that I called Ali at Karachi Foods, he wants a price list on Friday'. " +
        "Put the company in `customer`, the details in `text`, and any date to act on in `followUpOn`. Returns the saved note and its id.",
      inputSchema: z.object({
        customer,
        text: z.string().trim().min(1).max(2000).describe("The note itself, in plain words. Up to 2,000 characters."),
        followUpOn: z.iso
          .date()
          .optional()
          .describe("Optional follow-up date in YYYY-MM-DD format, for example '2026-12-04'. Leave out if there is none."),
      }),
      outputSchema: NoteSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      const note = await createNote(env.NOTES, input);
      return {
        content: [{ type: "text", text: `Saved note ${note.id} for ${note.customer}.` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Stockroom Notes: permanently delete one saved customer note by its id. " +
        "Use when the user asks to delete, remove, clear or erase a note (for example 'delete the Lahore Traders note'). " +
        "To remove several notes, call it once per note. " +
        "If you're not sure which note they mean, call list_notes first and confirm with the user.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({ deleted: z.literal(true), id: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      try {
        await deleteNote(env.NOTES, id);
      } catch (error) {
        if (error instanceof NoteNotFoundError) {
          return toolError(`No note has id ${id}, so nothing was deleted. Call list_notes to check the id.`);
        }
        throw error;
      }
      return { content: [{ type: "text", text: `Deleted note ${id}.` }], structuredContent: { deleted: true, id } };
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
