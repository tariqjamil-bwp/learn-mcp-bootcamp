// Search by meaning: the work behind search_sales_policy and find_products. mcp.ts only registers the tools.
//
// How a search goes:
//   1. Embed the question FIRST, with no database connection open (the model call can be slow).
//   2. Inside forTenant (which sets the company for Postgres), fetch the nearest passages.
//   3. Drop every passage below the threshold. If none is left, the answer is "abstain".
//
// The SQL, the thresholds and the ranking live in search-core.ts (no Worker-only imports), so the
// retrieval quality script runs the same code. Re-exported here so other files keep importing from here.
import { forTenant } from "./db";
import { embed, toVectorText } from "./embed";
import { EMBEDDED_PRODUCTS_SQL, type FoundPassage, type FoundProduct, searchPassages, searchProducts } from "./search-core";
import type { TenantContext } from "./tenant";

export { FIND_PRODUCTS_SQL, POLICY_LIMIT, POLICY_SEARCH_SQL, POLICY_THRESHOLD, PRODUCT_LIMIT, PRODUCT_THRESHOLD } from "./search-core";
export type { FoundPassage, FoundProduct } from "./search-core";

// The question could not be turned into numbers (Workers AI down, wrong answer shape...).
export class EmbeddingError extends Error {}

async function embedQuestion(text: string): Promise<string> {
  try {
    const [vector] = await embed([text]);
    return toVectorText(vector!);
  } catch (error) {
    // Labels only in the log: no question text, no stack.
    console.error("embedding failed", { name: (error as Error).name });
    throw new EmbeddingError("embedding failed");
  }
}

export async function searchPolicy(ctx: TenantContext, question: string): Promise<{ abstained: boolean; nothingLoaded: boolean; passages: FoundPassage[] }> {
  const vector = await embedQuestion(question);
  const { abstained, passages, candidates } = await forTenant(ctx, (q) => searchPassages(q, ctx.orgId, vector));
  // `candidates` (the below-threshold passages) is deliberately not passed on, only whether there were any: the search
  // returns the nearest passages however far away, so none at all means this company has no policies loaded.
  return { abstained, nothingLoaded: candidates.length === 0, passages };
}

export async function findProducts(ctx: TenantContext, description: string): Promise<{ products: FoundProduct[]; embeddedCount: number }> {
  const vector = await embedQuestion(description);
  return forTenant(ctx, async (q) => {
    const { products } = await searchProducts(q, ctx.orgId, vector);
    // Only when nothing matched: were there any embedded products at all? (Tells "not loaded yet" from "no match".)
    const embeddedCount = products.length > 0 ? products.length : Number((await q(EMBEDDED_PRODUCTS_SQL, [ctx.orgId]))[0]?.n ?? 0);
    return { products, embeddedCount };
  });
}
