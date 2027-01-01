// What the three sales tools do. mcp.ts only registers the tools; the work is here.
// Every function takes the caller's tenant context (ctx) as its FIRST argument. Nothing here
// reads a company id from tool input. The company is guarded twice:
//   1. our SQL filters on it ($1), and
//   2. forTenant tells Postgres, whose row-level security hides every other company's rows.
// Queries inside one forTenant run one after another, because they share one connection.
import { type Query, type Row, forTenant } from "./db";
import { announceEvents, recordOrderEvents } from "./events";
import type { TenantContext } from "./tenant";
import { QUESTIONS, type QuestionName } from "./questions";
import { COLUMNS_SQL, COMPARE, COMPARE_TOPICS, CONSTRAINTS_SQL, COUNTS_SQL, CREATE_ORDER_SQL, FLAT_ANOMALIES, LIST_ORDERS_SQL, SUMMARY_TOTALS_SQL, type CompareTopic } from "./sales-sql";

export { COMPARE_TOPICS };

// The five business tables, in the public schema. (public.schema_migrations is the
// migration runner's own bookkeeping, so it is not listed.)
const TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

export type Filters = { from?: string; to?: string; limit: number };

const runQuestion = (q: Query, orgId: string, name: QuestionName, f: Filters) =>
  q(QUESTIONS[name].sql, [orgId, f.from ?? null, f.to ?? null, f.limit]);

export async function answerQuestion(ctx: TenantContext, name: QuestionName, f: Filters): Promise<Row[]> {
  const { orgId } = ctx;
  return forTenant(ctx, (q) => runQuestion(q, orgId, name, f));
}

// ---- describe_schema ----------------------------------------------------------------

export async function describeSchema(ctx: TenantContext) {
  const { orgId } = ctx;
  return forTenant(ctx, async (q) => ({
    tables: [...TABLES],
    columns: await q(COLUMNS_SQL),
    constraints: await q(CONSTRAINTS_SQL),
    rowCounts: await q(COUNTS_SQL, [orgId]),
  }));
}

// ---- compare_designs ----------------------------------------------------------------
// The flat table (staging.flat_sales) is the original spreadsheet. It has NO company
// column: it is a shared, made-up sample that is the same for everyone and holds no
// customer's real data. The normalized side is always filtered by the caller's company.

export async function compareDesigns(ctx: TenantContext, topic: CompareTopic) {
  const { orgId } = ctx;
  return forTenant(ctx, async (q) => ({
    topic,
    flat: await q(COMPARE[topic].flat),
    normalized: await q(COMPARE[topic].normalized, [orgId]),
    anomalies: {
      customersWithSeveralCities: await q(FLAT_ANOMALIES.customersWithSeveralCities),
      cellsWithSeveralProducts: await q(FLAT_ANOMALIES.cellsWithSeveralProducts),
    },
  }));
}

// Plain-words list of where the two designs disagree (computed here, not by the model).
export function describeDifferences(result: Awaited<ReturnType<typeof compareDesigns>>): string[] {
  const out: string[] = [];
  if (result.topic === "revenue_by_city") {
    const flat = new Map(result.flat.map((r) => [String(r.city), Number(r.revenue)]));
    const norm = new Map(result.normalized.map((r) => [String(r.city), Number(r.revenue)]));
    for (const city of [...new Set([...flat.keys(), ...norm.keys()])].sort()) {
      const a = flat.get(city) ?? 0;
      const b = norm.get(city) ?? 0;
      if (Math.abs(a - b) > 0.005) out.push(`City ${city}: flat table says ${a}, normalized tables say ${b}.`);
    }
  } else if (result.topic === "total_revenue") {
    const a = Number(result.flat[0]?.revenue ?? 0);
    const b = Number(result.normalized[0]?.revenue ?? 0);
    out.push(
      Math.abs(a - b) < 0.005
        ? `Total revenue is the same in both designs (${a}): normalizing changed the shape, not the money.`
        : `Total revenue differs: flat ${a}, normalized ${b}. Your company's data was changed after it was copied from the spreadsheet.`,
    );
  } else {
    for (const r of result.flat) out.push(`Flat table: ${String(r.product)} has several prices (${String(r.prices)}) with no way to tell which is current.`);
    for (const r of result.normalized)
      out.push(`Normalized: ${String(r.product)} has ONE catalogue price (${String(r.catalogue_price)}); the prices charged (${String(r.prices_charged)}) are kept on each order line on purpose.`);
  }
  for (const r of result.anomalies.customersWithSeveralCities)
    out.push(`Flat table: ${String(r.customer)} has several cities (${String(r.cities)}). The normalized customers table stores one city per customer.`);
  if (result.anomalies.cellsWithSeveralProducts.length > 0)
    out.push(`Flat table: ${result.anomalies.cellsWithSeveralProducts.length} cell(s) hold several products in one value (breaks first normal form).`);
  return out;
}

// ---- list_orders --------------------------------------------------------------------
// The cursor is the (date, id) of the last order on the page, encoded as one opaque
// string. It holds no company and no secret, and it only ever travels back as SQL
// parameters, so a forged cursor can at worst change where the page starts.

export type OrderFilters = { from?: string; to?: string; customer?: string; product?: string; limit: number; cursor?: string };

export function encodeCursor(orderDate: string, orderId: string): string {
  return btoa(`${orderDate}|${orderId}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Returns null for anything that is not exactly "YYYY-MM-DD|digits".
export function decodeCursor(cursor: string): { date: string; id: string } | null {
  try {
    const text = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    const m = /^(\d{4}-\d{2}-\d{2})\|(\d{1,18})$/.exec(text);
    return m ? { date: m[1]!, id: m[2]! } : null;
  } catch {
    return null;
  }
}

// Asks for one row more than the page size, only to learn whether another page exists.
export async function listOrders(ctx: TenantContext, f: OrderFilters): Promise<{ orders: Row[]; nextCursor: string | null } | "bad_cursor"> {
  const { orgId } = ctx;
  const c = f.cursor ? decodeCursor(f.cursor) : null;
  if (f.cursor && !c) return "bad_cursor";
  const params = [orgId, f.from ?? null, f.to ?? null, f.customer ?? null, f.product ?? null, c?.date ?? null, c?.id ?? null, f.limit + 1];
  const rows = await forTenant(ctx, (q) => q(LIST_ORDERS_SQL, params));
  const orders = rows.slice(0, f.limit);
  const last = orders[orders.length - 1];
  const nextCursor = rows.length > f.limit && last ? encodeCursor(String(last.order_date), String(last.order_id)) : null;
  return { orders, nextCursor };
}

// ---- get_sales_summary --------------------------------------------------------------
// Totals by month, product or customer. The grouped rows reuse the fixed questions from
// questions.ts; only the grand totals are new SQL.

const SUMMARY_QUESTION = { month: "monthly_revenue", product: "top_products", customer: "best_customers" } as const;
export const SUMMARY_GROUPS = ["month", "product", "customer"] as const;
export type SummaryGroup = (typeof SUMMARY_GROUPS)[number];

export async function salesSummary(ctx: TenantContext, by: SummaryGroup, f: Filters) {
  const { orgId } = ctx;
  return forTenant(ctx, async (q) => {
    const totals = await q(SUMMARY_TOTALS_SQL, [orgId, f.from ?? null, f.to ?? null]);
    const rows = await runQuestion(q, orgId, SUMMARY_QUESTION[by], f);
    return { totals: totals[0] ?? { revenue: 0, orders: 0, units: 0 }, rows };
  });
}

// ---- create_order -------------------------------------------------------------------
// forTenant runs everything in ONE transaction: the order row and all its lines are saved together,
// or nothing is. The checks (unknown customer, unknown product) come BEFORE any insert,
// so a mistake the user can fix writes nothing at all.

export type NewOrder = { customerEmail: string; items: { product: string; quantity: number }[]; orderDate?: string };

export type CreatedOrder = {
  orderId: string;
  orderNo: string;
  orderDate: string;
  customer: string;
  lines: { product: string; quantity: number; unitPrice: number; lineTotal: number }[];
  total: number;
};

// A mistake the user can fix: it comes back as a message, not as an exception.
// `code` lets the bulk importer (step 12) say a fixed sentence of its own instead of echoing the CSV.
export type OrderProblem = { problem: string; code: "no_customer" | "no_product" };

export async function createOrder(ctx: TenantContext, input: NewOrder): Promise<CreatedOrder | OrderProblem> {
  const { orgId } = ctx;
  const result = await forTenant(ctx, (q) => createOrderWith(q, orgId, input, ctx.userId));
  // Step 15: the order and its events are committed. Now (and only now) tell the events queue.
  if (!("problem" in result)) await announceEvents(ctx);
  return result;
}

// The same work on a connection that is already open. createOrder opens its own transaction;
// the bulk importer calls this inside ITS transaction, so a row's order and its "done" marker commit together.
export async function createOrderWith(q: Query, orgId: string, input: NewOrder, actor: string): Promise<CreatedOrder | OrderProblem> {
  const customer = (await q(CREATE_ORDER_SQL.customer, [orgId, input.customerEmail]))[0];
  if (!customer) return { code: "no_customer", problem: `No customer with the email ${input.customerEmail} in your company. Check the email, or ask for the customer list first.` };

  const keys = input.items.map((i) => i.product.toLowerCase());
  const found = await q(CREATE_ORDER_SQL.products, [orgId, keys]);
  const foundKeys = new Set(found.map((r) => String(r.key)));
  const missing = input.items.filter((i) => !foundKeys.has(i.product.toLowerCase())).map((i) => i.product);
  if (missing.length > 0) return { code: "no_product", problem: `These products are not in your catalogue: ${missing.join(", ")}. Check the spelling and try again. Nothing was saved.` };

  const order = (await q(CREATE_ORDER_SQL.order, [orgId, customer.customer_id, input.orderDate ?? null]))[0]!;
  const lines = await q(CREATE_ORDER_SQL.items, [orgId, order.order_id, keys, input.items.map((i) => i.quantity)]);

  const nameById = new Map(found.map((r) => [String(r.product_id), String(r.name)]));
  const outLines = lines.map((l) => {
    const quantity = Number(l.quantity);
    const unitPrice = Number(l.unit_price);
    return { product: nameById.get(String(l.product_id)) ?? "", quantity, unitPrice, lineTotal: Math.round(quantity * unitPrice * 100) / 100 };
  });
  const total = Math.round(outLines.reduce((sum, l) => sum + l.lineTotal, 0) * 100) / 100;
  const created = {
    orderId: String(order.order_id),
    orderNo: String(order.order_no),
    orderDate: String(order.order_date),
    customer: String(customer.name),
    lines: outLines,
    total,
  };
  // Step 15: the events are written in THIS transaction, so they exist if and only if the order does.
  // `actor` is required (not optional) so no path can create an order and forget its events.
  await recordOrderEvents(q, orgId, created, actor);
  return created;
}
