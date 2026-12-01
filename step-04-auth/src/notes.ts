// Notes storage in Workers KV. The tools in index.ts call these functions and
// never touch KV keys directly, so the storage layout lives in one place.
//
// Layout: one KV key per note, `org:<orgId>:user:<userId>:note:<reverseTime>:<id>`.
// The company and the user are part of every key, so a list or a lookup can only
// ever see keys under the caller's own prefix. The value is the full note as JSON;
// the key's metadata holds a small summary, so list_notes can answer from a single
// KV list call without reading every note.
import { z } from "zod";

export const NoteSchema = z.object({
  id: z.string(),
  customer: z.string(),
  text: z.string(),
  followUpOn: z.string().optional(),
  createdAt: z.string(),
});
export type Note = z.infer<typeof NoteSchema>;

export const NoteSummarySchema = z.object({
  id: z.string(),
  customer: z.string(),
  preview: z.string(),
  followUpOn: z.string().optional(),
  createdAt: z.string(),
});
export type NoteSummary = z.infer<typeof NoteSummarySchema>;

export class NoteNotFoundError extends Error {}
export class InvalidIdError extends Error {}

// Who is asking. Both values come from the verified sign-in token and the member
// table (see identity.ts), never from tool arguments.
export type Scope = { orgId: string; userId: string };

// ':' separates the parts of a key, so an id containing ':' (or '*', '/', spaces...)
// could point into somebody else's part of the key space. Only plain ids pass.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
function assertSafe(value: string, what: string): void {
  if (!SAFE_ID.test(value)) throw new InvalidIdError(`Invalid ${what}.`);
}

// The start of every key this caller owns.
function prefixFor(scope: Scope): string {
  assertSafe(scope.orgId, "company id");
  assertSafe(scope.userId, "user id");
  return `org:${scope.orgId}:user:${scope.userId}:note:`;
}
// KV lists keys in lexicographic order. Subtracting the time from a large
// number makes newer notes sort first.
const MAX_TIME = 9_999_999_999_999;

function keyFor(scope: Scope, note: Pick<Note, "id" | "createdAt">): string {
  const reverseTime = String(MAX_TIME - Date.parse(note.createdAt)).padStart(13, "0");
  return `${prefixFor(scope)}${reverseTime}:${note.id}`;
}

function summarize(note: Note): NoteSummary {
  const firstLine = note.text.split("\n")[0] ?? "";
  const preview = firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
  return { id: note.id, customer: note.customer, preview, followUpOn: note.followUpOn, createdAt: note.createdAt };
}

// Finds a note's key from its id. Ids aren't the key prefix, so we scan the
// summaries. Fine for a notes demo; step 5 moves business data to Postgres.
// Only keys under the caller's own prefix are scanned.
async function findKey(kv: KVNamespace, scope: Scope, id: string): Promise<string | null> {
  assertSafe(id, "note id");
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix: prefixFor(scope), cursor });
    const match = page.keys.find((k) => k.name.endsWith(`:${id}`));
    if (match) return match.name;
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return null;
}

export async function createNote(
  kv: KVNamespace,
  scope: Scope,
  input: { customer: string; text: string; followUpOn?: string },
): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    customer: input.customer,
    text: input.text,
    followUpOn: input.followUpOn,
    createdAt: new Date().toISOString(),
  };
  await kv.put(keyFor(scope, note), JSON.stringify(note), { metadata: summarize(note) });
  return note;
}

export async function getNote(kv: KVNamespace, scope: Scope, id: string): Promise<Note | null> {
  const key = await findKey(kv, scope, id);
  if (!key) return null;
  const raw = await kv.get(key);
  return raw ? NoteSchema.parse(JSON.parse(raw)) : null;
}

export async function listNotes(
  kv: KVNamespace,
  scope: Scope,
  options: { customer?: string; limit: number },
): Promise<{ notes: NoteSummary[]; total: number }> {
  const needle = options.customer?.toLowerCase();
  const matches: NoteSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list<NoteSummary>({ prefix: prefixFor(scope), cursor });
    for (const key of page.keys) {
      if (!key.metadata) continue;
      if (needle && !key.metadata.customer.toLowerCase().includes(needle)) continue;
      matches.push(key.metadata);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return { notes: matches.slice(0, options.limit), total: matches.length };
}

export async function deleteNote(kv: KVNamespace, scope: Scope, id: string): Promise<void> {
  const key = await findKey(kv, scope, id);
  if (!key) throw new NoteNotFoundError(id);
  await kv.delete(key);
}
