// Step 12: bulk order imports with Cloudflare Queues.
//
//   bulk_import_orders (producer)      CSV text -> imports row in Neon -> batches of 50 rows -> queue -> answer at once
//   queue() handler    (consumer)      each message -> re-check the person -> insert orders -> record every row
//   get_import_status                  read what the consumer recorded
//
// Tenant rule, same as every step: the company and user come from the verified token (producer) or from
// the message's TenantEnvelope (consumer). A queue message is NOT a login: the consumer re-reads the
// person's membership and role from D1 before every batch, and every write goes through forTenant,
// so row-level security applies exactly as it does for a tool call.
//
// Python picture: the producer is `queue.put(batch)`, the consumer is a worker loop doing
// `for msg in queue: process(msg)`, and `import_rows` is a "processed" set kept in the database
// so processing the same message twice changes nothing.
import { planAllows } from "./billing";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { type NumberedRow, headerMatches, parseCsv, toBatches } from "./csv";
import { announceEvents } from "./events";
import { errorLabel, inSpan, logEvent } from "./observe";
import { createOrderWith } from "./sales";
import { ORG_CLAIM, type Role, type TenantContext, resolveTenant, routingFor } from "./tenant";
import { TenantEnvelope, makeEnvelope } from "./tenant-names";

// Step 18: each environment has its own queue names (see the note in events.ts), so the dead-letter queue is
// recognised by its "-dlq" ending and not by one fixed name.
export const isImportsDlq = (queue: string): boolean => queue.endsWith("-dlq");
export const BATCH_SIZE = 50; // rows per queue message
export const MAX_ROWS = 2000; // per import: 40 messages
export const MAX_CSV_CHARS = 200_000; // the CSV travels inside the tool call, through the model's context
// Who may import. A member can already call create_order, so a member may import; change this to ["admin"] to restrict it.
export const IMPORT_ROLES: readonly Role[] = ["admin", "member"];

// ---- the message -----------------------------------------------------------------------------
// Tenant envelope + which import + which rows. The rows are raw text cells: the consumer validates them.
export const ImportMessage = z.object({
  envelope: TenantEnvelope,
  importId: z.uuid(),
  batchNo: z.number().int().min(1),
  rows: z.array(z.object({ rowNo: z.number().int().min(1), fields: z.array(z.string().max(300)).max(20) })).min(1).max(BATCH_SIZE),
});
export type ImportMessage = z.infer<typeof ImportMessage>;

// ---- producer: start an import ---------------------------------------------------------------

export type StartedImport = { importId: string; totalRows: number; batches: number };

// Returns a mistake the user can fix as {problem}, or the import id. The Neon row is written FIRST, so a
// message can never arrive for an import that does not exist.
export async function startImport(ctx: TenantContext, csv: string, queue: Pick<Queue, "sendBatch"> = env.ORDER_IMPORTS): Promise<StartedImport | { problem: string }> {
  if (csv.length > MAX_CSV_CHARS) return { problem: `The CSV is too large (limit ${MAX_CSV_CHARS} characters). Split it into smaller files and import them one at a time.` };
  const parsed = parseCsv(csv);
  if ("problem" in parsed) return parsed;
  const [header, ...dataRows] = parsed.rows;
  if (!header || !headerMatches(header)) return { problem: "The first line must be exactly: customer_email,product,quantity,order_date (order_date may be left empty in a row)." };
  if (dataRows.length === 0) return { problem: "The CSV has a header but no order rows." };
  if (dataRows.length > MAX_ROWS) return { problem: `The CSV has ${dataRows.length} rows. The limit is ${MAX_ROWS} per import. Split it and import the parts one at a time.` };

  const batches = toBatches(dataRows, BATCH_SIZE);
  const { orgId, userId } = ctx;
  const [created] = await forTenant(ctx, (q) =>
    q("INSERT INTO imports (org_id, started_by, total_rows, batches) VALUES ($1, $2, $3, $4) RETURNING import_id::text AS import_id", [orgId, userId, dataRows.length, batches.length]),
  );
  const importId = String(created!.import_id);

  const requestId = crypto.randomUUID();
  const messages = batches.map((rows, n) => ({
    contentType: "json" as const,
    body: ImportMessage.parse({ envelope: makeEnvelope(ctx, requestId), importId, batchNo: n + 1, rows }),
  }));
  try {
    // sendBatch takes up to 100 messages; MAX_ROWS / BATCH_SIZE = 40, so one call is enough.
    await inSpan("queue send order-imports", { "messaging.batch.message_count": messages.length, "import.rows": dataRows.length }, () => queue.sendBatch(messages));
  } catch (error) {
    // Nothing (or only some) rows were queued. Mark the import so the consumer skips any message that did arrive.
    await forTenant(ctx, (q) => q("UPDATE imports SET status = 'failed', reason = $3 WHERE org_id = $1 AND import_id = $2::uuid", [orgId, importId, "The rows could not be put on the queue."])).catch(() => {});
    throw error;
  }
  return { importId, totalRows: dataRows.length, batches: batches.length };
}

// ---- consumer --------------------------------------------------------------------------------

// Fixed sentences. They are stored and later shown to the model, so they never quote the CSV (a cell could hold instructions).
const REASON = {
  columns: "The row does not have exactly 4 columns.",
  email: "customer_email is not a valid email address.",
  product: "product is empty or longer than 100 characters.",
  quantity: "quantity must be a whole number from 1 to 1000.",
  date: "order_date must be empty or YYYY-MM-DD, and not in the future.",
  no_customer: "No customer with that email in your company.",
  no_product: "That product is not in your catalogue.",
  gave_up: "The row could not be saved after several tries. Import it again.",
} as const;

type CheckedRow = { ok: true; email: string; product: string; quantity: number; date: string | undefined } | { ok: false; reason: string };

export function checkRow(fields: string[], today = new Date().toISOString().slice(0, 10)): CheckedRow {
  if (fields.length !== 4) return { ok: false, reason: REASON.columns };
  const [email, product, qty, date] = fields.map((f) => f.trim()) as [string, string, string, string];
  if (!z.email().max(200).safeParse(email).success) return { ok: false, reason: REASON.email };
  if (product.length < 1 || product.length > 100) return { ok: false, reason: REASON.product };
  const quantity = /^\d{1,4}$/.test(qty) ? Number(qty) : 0;
  if (quantity < 1 || quantity > 1000) return { ok: false, reason: REASON.quantity };
  if (date !== "" && (!z.iso.date().safeParse(date).success || date > today)) return { ok: false, reason: REASON.date };
  return { ok: true, email, product, quantity, date: date === "" ? undefined : date };
}

// routingFor moved to tenant.ts in step 15 (the events consumer needs it too); the old import path still works.
export { routingFor };

export type Outcome = "processed" | "skipped" | "refused" | "dropped";

// One message. THROWS for trouble that may go away (Neon or D1 unreachable): the caller retries.
// RETURNS for trouble a retry cannot fix (bad message, unknown import, person removed): the caller acknowledges it.
export async function processImportMessage(body: unknown, db: D1Database = env.DB): Promise<Outcome> {
  const parsed = ImportMessage.safeParse(body);
  if (!parsed.success) {
    console.error("import message dropped: bad shape");
    return "dropped";
  }
  const { envelope, importId, rows } = parsed.data;

  // 1. Authority at run time: is this person STILL a member, with a role that may import? Read from D1 now.
  const who = await resolveTenant(db, { sub: envelope.userId, [ORG_CLAIM]: envelope.orgId });
  // Step 20: and does the company's plan, read from D1 now, STILL include imports? (A cancellation while this message waited in the queue ends it here.)
  const personGone = "response" in who || !IMPORT_ROLES.includes(who.ctx.role);
  const planGone = !personGone && !(await planAllows(db, envelope.orgId, "imports"));
  if (personGone || planGone) {
    const routing = await routingFor(db, envelope.orgId);
    if (!routing) return "dropped";
    const reason = planGone
      ? "The company's plan no longer includes bulk imports (it was cancelled or changed), so this import was stopped. Rows already saved stay."
      : "response" in who ? "The person who started this import is no longer a member of the company." : "The person who started this import no longer has a role that may import orders.";
    await forTenant(routing, (q) =>
      q(
        `UPDATE imports SET status = 'refused', reason = $4
         WHERE org_id = $1 AND import_id = $2::uuid AND started_by = $3 AND status = 'active'
           AND (SELECT count(*) FROM import_rows r WHERE r.org_id = imports.org_id AND r.import_id = imports.import_id) < total_rows`,
        [envelope.orgId, importId, envelope.userId, reason],
      ),
    );
    return "refused";
  }
  const ctx = who.ctx; // tier and database binding come from D1 too

  // 2. One transaction for the whole message: the orders and their markers commit together or not at all.
  return forTenant(ctx, async (q): Promise<Outcome> => {
    const [imp] = await q("SELECT status FROM imports WHERE org_id = $1 AND import_id = $2::uuid AND started_by = $3", [ctx.orgId, importId, ctx.userId]);
    if (!imp) {
      console.error("import message dropped: unknown import");
      return "dropped"; // not an import of this company and person, whatever the message claims
    }
    if (imp.status !== "active") return "skipped"; // refused or failed earlier: write nothing more

    // Idempotency: rows an earlier delivery of this message already finished are skipped.
    const finished = await q("SELECT row_no FROM import_rows WHERE org_id = $1 AND import_id = $2::uuid AND row_no = ANY($3::int[])", [ctx.orgId, importId, rows.map((r) => r.rowNo)]);
    const seen = new Set(finished.map((r) => Number(r.row_no)));

    const mark = (rowNo: number, status: "done" | "failed", reason: string | null, orderId: string | null) =>
      // The primary key (org_id, import_id, row_no) is the last guard: a second insert of the same row throws and rolls the batch back.
      q("INSERT INTO import_rows (org_id, import_id, row_no, status, reason, order_id) VALUES ($1, $2::uuid, $3, $4, $5, $6::bigint)", [ctx.orgId, importId, rowNo, status, reason, orderId]);

    for (const row of rows as NumberedRow[]) {
      if (seen.has(row.rowNo)) continue;
      const checked = checkRow(row.fields);
      if (!checked.ok) {
        await mark(row.rowNo, "failed", checked.reason, null);
        continue;
      }
      const result = await createOrderWith(q, ctx.orgId, { customerEmail: checked.email, items: [{ product: checked.product, quantity: checked.quantity }], orderDate: checked.date }, ctx.userId);
      if ("problem" in result) await mark(row.rowNo, "failed", REASON[result.code], null);
      else await mark(row.rowNo, "done", null, result.orderId);
    }
    return "processed";
  });
}

// A message that used up its retries lands here (the dead-letter queue). Its rows are recorded as failed, so
// get_import_status can say so instead of showing the import as stuck.
export async function recordDeadLetter(body: unknown, db: D1Database = env.DB): Promise<void> {
  const parsed = ImportMessage.safeParse(body);
  if (!parsed.success) return;
  const { envelope, importId, rows } = parsed.data;
  const routing = await routingFor(db, envelope.orgId);
  if (!routing) return;
  await forTenant(routing, (q) =>
    q(
      `INSERT INTO import_rows (org_id, import_id, row_no, status, reason)
       SELECT i.org_id, i.import_id, t.row_no, 'failed', $4 FROM imports i, unnest($3::int[]) AS t(row_no)
       WHERE i.org_id = $1 AND i.import_id = $2::uuid AND i.started_by = $5
       ON CONFLICT DO NOTHING`,
      [envelope.orgId, importId, rows.map((r) => r.rowNo), REASON.gave_up, envelope.userId],
    ),
  );
}

// The Worker's queue() handler calls this. Each message is acknowledged or retried on its own, so one bad
// message does not make the rest of the batch run again.
export async function handleQueue(batch: MessageBatch<unknown>, db: D1Database = env.DB): Promise<void> {
  const dead = isImportsDlq(batch.queue);
  for (const msg of batch.messages) {
    const started = Date.now();
    // Step 17: one log line per message. The org comes from the envelope, so a stuck import can be found by company.
    const envelope = TenantEnvelope.safeParse((msg.body as { envelope?: unknown } | null)?.envelope);
    const org = envelope.success ? envelope.data.orgId : undefined;
    const log = (result: string, error?: unknown) =>
      logEvent("queue_message", { queue: dead ? "order-imports-dlq" : "order-imports", org, result, error_type: error ? errorLabel(error) : undefined, attempts: msg.attempts, duration_ms: Date.now() - started });
    try {
      const outcome = await inSpan("queue process order-imports", { "tenant.org_id": org, "messaging.attempts": msg.attempts, "messaging.dead_letter": dead }, async () => {
        if (dead) {
          await recordDeadLetter(msg.body, db);
          return "gave_up" as const;
        }
        const result = await processImportMessage(msg.body, db);
        // Step 15: the rows (and their order events) are committed; tell the events queue once for the whole message.
        if (result === "processed" && envelope.success) await announceEvents(envelope.data);
        return result;
      });
      msg.ack();
      log(outcome);
    } catch (error) {
      const { name, code } = error as { name?: string; code?: string };
      console.error("import message failed, will retry", { name, code, attempts: msg.attempts });
      // Back off: 5, 10, 20 ... seconds, at most a minute. After max_retries the queue moves it to the dead-letter queue.
      msg.retry({ delaySeconds: Math.min(60, 5 * 2 ** Math.max(0, msg.attempts - 1)) });
      log("retry", error);
    }
  }
}

// ---- status ----------------------------------------------------------------------------------

export type ImportStatus = {
  importId: string;
  state: "running" | "finished" | "refused" | "failed";
  totalRows: number;
  rowsDone: number;
  rowsFailed: number;
  note: string | null;
  failures: { rowNo: number; reason: string }[];
  moreFailures: number;
};

const MAX_FAILURES_SHOWN = 10;

// Only the caller's own imports (started_by), in the caller's company (RLS + org_id). With an id: that one,
// with up to 10 failed rows. Without: the five newest, counts only.
export async function importStatus(ctx: TenantContext, importId?: string): Promise<ImportStatus[]> {
  const { orgId, userId } = ctx;
  return forTenant(ctx, async (q) => {
    const rows = await q(
      `SELECT i.import_id::text AS import_id, i.status, i.reason, i.total_rows,
              count(r.row_no) FILTER (WHERE r.status = 'done')::int AS rows_done,
              count(r.row_no) FILTER (WHERE r.status = 'failed')::int AS rows_failed
       FROM imports i LEFT JOIN import_rows r ON r.org_id = i.org_id AND r.import_id = i.import_id
       WHERE i.org_id = $1 AND i.started_by = $2 AND ($3::uuid IS NULL OR i.import_id = $3::uuid)
       GROUP BY i.org_id, i.import_id ORDER BY i.created_at DESC LIMIT 5`,
      [orgId, userId, importId ?? null],
    );
    const out: ImportStatus[] = [];
    for (const r of rows) {
      const rowsDone = Number(r.rows_done);
      const rowsFailed = Number(r.rows_failed);
      const totalRows = Number(r.total_rows);
      const state = r.status === "refused" ? "refused" : r.status === "failed" ? "failed" : rowsDone + rowsFailed >= totalRows ? "finished" : "running";
      const failures = importId && rowsFailed > 0
        ? (await q("SELECT row_no, reason FROM import_rows WHERE org_id = $1 AND import_id = $2::uuid AND status = 'failed' ORDER BY row_no LIMIT $3", [orgId, importId, MAX_FAILURES_SHOWN])).map((f) => ({ rowNo: Number(f.row_no), reason: String(f.reason ?? "") }))
        : [];
      out.push({ importId: String(r.import_id), state, totalRows, rowsDone, rowsFailed, note: (r.reason as string | null) ?? null, failures, moreFailures: Math.max(0, rowsFailed - failures.length) });
    }
    return out;
  });
}
