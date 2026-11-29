# Step 03 notes: Resources and prompts

**Live MCP URL:** https://learn-mcp-step-03.tj-yazman.workers.dev/mcp

The step 02 notes server (Workers KV, binding `NOTES`) now offers the same notes three ways: as tools, as resources and through one prompt.

| Feature | Primitive | Who chooses it | Why |
| --- | --- | --- | --- |
| `list_notes`, `get_note` | tool | the model | The model decides when it needs to look notes up while answering. |
| `create_note`, `delete_note` | tool | the model | They change data, so they must be actions with annotations (`destructiveHint` on delete). A resource is read-only. |
| `note://{id}` (one per note) | resource template | the app or user | A rep attaches one note to a chat on purpose. `resources/list` fills the picker, `resources/read` returns the text. |
| `summarize_notes` (optional `tag`) | prompt | the user | A repeated request ("summarize my notes") the user starts from a menu. |

## How it works

- `note://{id}` is a resource template. `list` returns every note as `{ uri, name }`. `read` takes the `{id}` from the URI and returns the note text. An unknown id throws an error, so an app can tell "no such note" from "empty note".
- The `get_note` tool and the resource use the same `noteText()` helper, so the text is identical.
- `summarize_notes` takes an optional `tag`. Notes have no tag field, so `tag` filters by customer name. The prompt's message tells the model to call `list_notes` and `get_note` (or read the `note://` resources), group by customer and list follow-ups.
- `create_note` and `delete_note` call `handler.notify.resourcesChanged()`. This reaches only clients that hold an open `subscriptions/listen` stream on the same handler. The Worker is stateless (a fresh server per request), so most clients will not see it. That is fine here: clients can call `resources/list` again whenever they need the list.
- Notes live in KV, so all three routes read the same data. Tests from step 02 still pass (`npm test`).

## Why prompts are rarely used today, and how skills differ

- A prompt is a fixed message a **person** picks from a menu. Many clients do not show a prompt menu at all, so the feature is invisible to users and to the model.
- A skill served over MCP (step 10) is picked by the **model**. It loads only when the task needs it, so it costs no context until then. It is plain text, so any client that can read resources can use it. That is why it works across clients, and why it has largely replaced prompts.
- For this server, a skill like "weekly notes summary" would be the longer-term home of `summarize_notes`.

## Review: is each feature in the right place?

- Tools stay tools: the model must be able to act (create, delete, search) without the user attaching anything.
- Notes as resources: good fit, because a note is read-only data with a fixed address.
- `summarize_notes` as a prompt: fine for this step. Candidate to move to a skill in step 10.
- Nothing needs to move yet. Keeping `get_note` as a tool matters because ChatGPT may not show resources.

## Run, test, deploy

```bash
cd step-03-resources-and-prompts
npm install
npm run typecheck
npm test
npm run deploy
```

## Test it

MCP Inspector (`HOST=localhost npx @modelcontextprotocol/inspector`, URL `https://learn-mcp-step-03.tj-yazman.workers.dev/mcp`, Streamable HTTP):
1. **Resources** tab: list resources, then read one `note://<id>`.
2. **Prompts** tab: run `summarize_notes`, with and without `tag`.

Claude (claude.ai or Desktop): add the connector, then use the **+** menu to attach a note as a resource, and type `/` to run the prompt.
ChatGPT: see Results below.

## Results

- **Inspector (tested 29 Nov 2026):** `resources/list` shows the notes, `resources/read` returns the note text, and `summarize_notes` returns its message with and without `tag`. Inspector tabs appeared only after redeploying the final code.
- **Claude (claude.ai):** the connector menu lists the notes as resources. Attaching one and asking "what does the note say?" made Claude read it (`claude.png`). Claude did not list `summarize_notes` when I typed `/`, so the prompt could only be run from the Inspector (`inspector-prompt.png`).
- **ChatGPT:** no menu for resources or prompts was found. Asking "summarize notes" made ChatGPT use the notes tools (`list_notes`, `get_note`) and give a grouped summary (`chatgpt.png`). So `get_note` stays a tool: it is the only route that works in every client.
- Mistake caught: an old copy of `src/index.ts` was deployed first, so the Inspector showed no Resources or Prompts tab. Redeploying fixed it.
