// Step 04 (tools unchanged from step 03; sign-in is added in index.ts and auth.ts).
// Step 03: account notes for Stockroom's sales reps, stored in Workers KV.
// New in step 03: the same notes are also offered as resources (note://{id}) and
// through one prompt (summarize_notes). Notes still live in KV, so all three
// routes (tools, resources, prompt) read the same data.
//
// Same two lifetimes as step 01:
// - `handler` is created once, when the Worker starts.
// - `createServer` runs on EVERY request and builds a fresh McpServer.
// Notes live in KV, never in the Worker's memory: an isolate can be stopped or
// copied to another data centre at any time, so memory would lose or split them.
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { currentIdentity } from "./identity";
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

// The caller's company and user, from the verified token (see identity.ts).
// Tools never accept these as input.
function scope() {
  const { orgId, userId } = currentIdentity();
  return { orgId, userId };
}

// A tool error the model can act on: what went wrong, and what to do next.
function toolError(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

// Plain-text view of a note, shared by the get_note tool and the note:// resource.
function noteText(note: { customer: string; createdAt: string; text: string; followUpOn?: string }): string {
  const due = note.followUpOn ? `\nFollow up on: ${note.followUpOn}` : "";
  return `Note for ${note.customer} (${note.createdAt}):\n${note.text}${due}`;
}

function createServer(): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-04", title: "Stockroom Notes", version: "1.0.0" },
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
      const { notes, total } = await listNotes(env.NOTES, scope(), { customer, limit });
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
      const note = await getNote(env.NOTES, scope(), id);
      if (!note) return toolError(`No note has id ${id}. Call list_notes to see the notes that exist and their ids.`);
      return {
        content: [{ type: "text", text: noteText(note) }],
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
      const note = await createNote(env.NOTES, scope(), input);
      // No change notification here: it would go to every open listener in this Worker,
      // including other companies. Tenant-scoped events come in step 15.
      return {
        content: [{ type: "text", text: `Saved note ${note.id} for ${note.customer}.` }],
        structuredContent: note,
      };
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
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
        await deleteNote(env.NOTES, scope(), id);
      } catch (error) {
        if (error instanceof NoteNotFoundError) {
          return toolError(`No note has id ${id}, so nothing was deleted. Call list_notes to check the id.`);
        }
        throw error;
      }
      return { content: [{ type: "text", text: `Deleted note ${id}.` }], structuredContent: { deleted: true, id } };
    },
  );

  // Resource template: one pattern, many notes. Who chooses it: the app or the user
  // (they attach a note), not the model. `list` powers the picker; `read` returns one note.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const { notes } = await listNotes(env.NOTES, scope(), { limit: 100 });
        return {
          resources: notes.map((n) => ({
            uri: `note://${n.id}`,
            name: `${n.customer}: ${n.preview}`,
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Customer note",
      description: "One saved Stockroom customer note (call, meeting, order, payment or follow-up), addressed as note://<id>.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      // {id} can be a string or a list of strings; we need exactly one string.
      const raw = variables.id;
      const id = Array.isArray(raw) ? raw[0] : raw;
      const note = id ? await getNote(env.NOTES, scope(), id) : null;
      if (!note) throw new Error(`No note has id ${id}.`);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: noteText(note) }] };
    },
  );

  // Prompt: a ready-made message the USER picks (for example from a slash menu).
  // The `tag` filters by customer name, because our notes have no tag field.
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Ask for a summary of the user's Stockroom customer notes, optionally only for one customer.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .max(120)
          .optional()
          .describe("Optional customer name (or part of it) to limit the summary to. Leave out for all notes."),
      }),
    },
    ({ tag }) => {
      const scope = tag ? `the notes for customers matching "${tag}"` : "all my notes";
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text:
                `Summarize ${scope} from Stockroom Notes. ` +
                `Call list_notes${tag ? ` with customer "${tag}"` : ""} to find them, then read each one (get_note, or the note:// resources) for the full text. ` +
                "Group the summary by customer. List every follow-up date, soonest first, and say which promises or payments are still open. " +
                "Keep it short. Do not invent notes that are not there.",
            },
          },
        ],
      };
    },
  );

  return server;
}

// Created once per Worker instance; it calls createServer for each request to /mcp.
// Exported so index.ts can put the sign-in check in front of it (and tests can call it directly).
export const handler = createMcpHandler(createServer, { route: "/mcp" });
