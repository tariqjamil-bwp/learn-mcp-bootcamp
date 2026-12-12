// What the three sales tools do. mcp.ts only registers the tools; the work is here.
// Every function takes the caller's company id (orgId) as its FIRST argument, and passes
// it to the database as $1. Nothing here reads a company id from tool input.
import { type Row, query } from "./db";
import { QUESTIONS, type QuestionName } from "./questions";
import { COLUMNS_SQL, COMPARE, COMPARE_TOPICS, CONSTRAINTS_SQL, COUNTS_SQL, FLAT_ANOMALIES, type CompareTopic } from "./sales-sql";

export { COMPARE_TOPICS };

// The five business tables, in the public schema. (public.schema_migrations is the
// migration runner's own bookkeeping, so it is not listed.)
const TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

export type Filters = { from?: string; to?: string; limit: number };

export async function answerQuestion(orgId: string, name: QuestionName, f: Filters): Promise<Row[]> {
  return query(QUESTIONS[name].sql, [orgId, f.from ?? null, f.to ?? null, f.limit]);
}

// ---- describe_schema ----------------------------------------------------------------

export async function describeSchema(orgId: string) {
  const [columns, constraints, counts] = await Promise.all([
    query(COLUMNS_SQL),
    query(CONSTRAINTS_SQL),
    query(COUNTS_SQL, [orgId]),
  ]);
  return { tables: [...TABLES], columns, constraints, rowCounts: counts };
}

// ---- compare_designs ----------------------------------------------------------------
// The flat table (staging.flat_sales) is the original spreadsheet. It has NO company
// column: it is a shared, made-up sample that is the same for everyone and holds no
// customer's real data. The normalized side is always filtered by the caller's company.

export async function compareDesigns(orgId: string, topic: CompareTopic) {
  const [flat, normalized, severalCities, severalProducts] = await Promise.all([
    query(COMPARE[topic].flat),
    query(COMPARE[topic].normalized, [orgId]),
    query(FLAT_ANOMALIES.customersWithSeveralCities),
    query(FLAT_ANOMALIES.cellsWithSeveralProducts),
  ]);
  return { topic, flat, normalized, anomalies: { customersWithSeveralCities: severalCities, cellsWithSeveralProducts: severalProducts } };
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
