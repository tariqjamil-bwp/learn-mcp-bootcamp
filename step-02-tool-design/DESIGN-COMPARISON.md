# Bad tool design vs good tool design

The model picks and fills a tool only from what the tool tells it: its name, description, input schema and annotations. `src/bad-design.ts` (never registered) and `create_note` in `src/index.ts` do the same job.

| | Bad: `notes` | Good: `create_note` |
| --- | --- | --- |
| Name | `notes`. Could mean list, read, create or delete. | `create_note`. One verb, one job. |
| Description | None. The model has to guess when to call it. | Says what it does, when to use it ("note, log or remember something about a customer") and what it returns. |
| Granularity | One tool with an `action` string doing four jobs. | Four tools: `list_notes`, `get_note`, `create_note`, `delete_note`. |
| Input schema | `action: string`, `data: any`. The model can send "Add", "create" or a sentence, and anything as data. | `customer` 1–120 chars, `text` 1–2,000 chars, `followUpOn` must be `YYYY-MM-DD`. Each field has a description and an example. |
| Output | `"ok"`. No id, so the model can't read or delete the note later. | Text summary plus `structuredContent` with the new note's `id`, matching an `outputSchema`. |
| Annotations | None, so the host can't tell that it can delete data. | `delete_note` is marked `destructiveHint: true`; read tools are `readOnlyHint: true`. |
| Errors | Throws "bad action", or says "ok" when nothing was deleted. The model can't recover. | `isError: true` with a next step: "No note has id …. Call list_notes to see the notes that exist and their ids." |

## Why the good version gets called correctly more often

1. **The model chooses by name and description.** With `notes` and no description, "remember that Ali wants a price list" has nothing to match. `create_note`'s description names that exact situation.
2. **Tight schemas turn wrong calls into fixable errors.** With `data: any` a wrong shape is silently saved. With Zod limits and a date format, a bad call is rejected with a message saying which field is wrong, and the model retries correctly.
3. **One job per tool removes a guessing step.** The model doesn't have to invent the right `action` string.
4. **Returning the id makes the next call possible.** `get_note` and `delete_note` need an id. `"ok"` leaves the model stuck.
5. **Annotations let the host protect the user.** Claude and ChatGPT can run read-only tools with less friction and ask before running a destructive one.
6. **Errors that say what to do next** let the model fix its own mistake instead of giving up or repeating it.

## What I saw in Claude

Even with clear descriptions and server instructions, Claude sometimes answered "Note that I called Ali…" as a plain sentence instead of calling `create_note`. Naming the connector ("Save this in Stockroom Notes: …") made it call the tool. Lessons:

- The model decides only from words, and "note that" is also ordinary English. Descriptions raise the odds but don't force a call.
- Hosts are careful about write tools the user didn't clearly ask for, which is a good default.
- Clients cache a connector's tool list. After changing descriptions, remove and re-add the connector and open a new chat.
