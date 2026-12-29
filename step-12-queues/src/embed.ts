// Embeddings inside the Worker: picks the real model (env.AI) or the test embedder.
import { env } from "cloudflare:workers";
import { chooseEmbedder, embedWith } from "./embed-core";

export { DIMENSIONS, toVectorText } from "./embed-core";

// EMBEDDER is NOT in wrangler.jsonc on purpose: a deployed Worker always uses the real model.
// Only tests (vitest config) set it to "test".
export function embed(texts: string[]): Promise<number[][]> {
  const embedder = chooseEmbedder((env as { EMBEDDER?: string }).EMBEDDER);
  return embedWith(texts, embedder, env.AI);
}
