# Step 02 notes: Designing good tools

**Live MCP URL:** https://learn-mcp-step-02.tj-yazman.workers.dev/mcp

Account notes for Stockroom's sales reps, stored in Workers KV (binding `NOTES`).

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Summaries, newest first, optional customer filter, limit 1–50 | read-only |
| `get_note` | Full text of one note by id | read-only |
| `create_note` | Save a note: `customer`, `text`, optional `followUpOn` (YYYY-MM-DD) | write |
| `delete_note` | Delete one note by id | destructive |

- Every tool returns a short text summary plus `structuredContent` matching an `outputSchema`.
- Missing notes and bad input return `isError: true` with a next step ("Call list_notes…").
- The server sends `instructions` and the title "Stockroom Notes" so the model links the tools to the user's notes.
- Bad vs good design: `src/bad-design.ts` (never registered) and `DESIGN-COMPARISON.md`.

## Run, test, deploy

```bash
cd step-02-tool-design
npm install
npm run typecheck
npm test            # 4 tests: full CRUD flow, not-found error, schema errors, 20 concurrent creates
npm run dev         # http://localhost:8787/mcp (local KV)
npm run deploy
```

KV namespace created once with `npx wrangler kv namespace create NOTES`; its id is in `wrangler.jsonc` (not a secret).

## Prompts to test tool choice

1. Note that I called Ali at Karachi Foods, he wants a price list on Friday 4 December.
2. Show me my notes.
3. What did I write about Karachi Foods? Show the full note.
4. Add a note for Lahore Traders: they paid the November invoice.
5. Delete the Lahore Traders note.

Finding: Claude sometimes treats "Note that…" as plain text; "Save this in Stockroom Notes: …" reliably calls `create_note`. See DESIGN-COMPARISON.md.
