// Embeddings, without anything that only exists inside a Worker, so the Worker (src/embed.ts),
// the `npm run embed` script and the tests all share ONE copy of this code.
//
// An embedding turns text into a list of 1,024 numbers; texts with similar meaning get similar
// lists. Questions and passages MUST be embedded by the same model: numbers from two different
// models are not comparable, so the "closest" passage would be meaningless.

export const MODEL = "@cf/baai/bge-m3";
export const DIMENSIONS = 1024; // must match vector(1024) in db/migrations/0009
// Texts sent to the model per call. The generated types do not state a limit, so this is a
// cautious choice, not a measured one.
export const BATCH_SIZE = 50;

// The part of the Workers AI binding we use. The real `env.AI` fits it (its run() is typed by
// worker-configuration.d.ts: input { text: string | string[] }, output { data?: number[][] }).
export type AiBinding = { run(model: typeof MODEL, input: { text: string[] }): Promise<unknown> };

// Which embedder to use. Default is the real model. "test" is the deterministic stand-in for
// unit tests and CI. Any other value is an error, so a typo can't silently change the search.
export type EmbedderName = "real" | "test";

export function chooseEmbedder(value: string | undefined): EmbedderName {
  if (value === undefined || value === "") return "real";
  if (value === "test") return "test";
  throw new Error(`EMBEDDER must be "test" or unset, not "${value}".`);
}

// The test embedder: hash each word into one of 1,024 slots, count, then scale to length 1.
// The same text always gives the same vector, and texts that share words get close vectors.
// No network, no model. It is NOT meaningful search; it only makes tests repeatable.
export function testEmbedText(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    // FNV-1a: a tiny, stable hash. Math.imul keeps it in 32 bits.
    let hash = 0x811c9dc5;
    for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 0x01000193);
    vector[(hash >>> 0) % DIMENSIONS]! += 1;
  }
  const length = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  // A text with no words has no direction; a unit vector on slot 0 keeps it valid.
  if (length === 0) vector[0] = 1;
  return length === 0 ? vector : vector.map((x) => x / length);
}

// Fails loudly unless there is exactly one vector per text and every vector has 1,024 finite numbers.
export function checkVectors(texts: string[], vectors: unknown): number[][] {
  if (!Array.isArray(vectors)) throw new Error("The embedding model returned no vectors.");
  if (vectors.length !== texts.length) {
    throw new Error(`The embedding model returned ${vectors.length} vectors for ${texts.length} texts.`);
  }
  vectors.forEach((vector, i) => {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
      throw new Error(`Vector ${i} has ${Array.isArray(vector) ? vector.length : "no"} numbers; expected ${DIMENSIONS}.`);
    }
    if (!vector.every((x) => typeof x === "number" && Number.isFinite(x))) {
      throw new Error(`Vector ${i} contains a value that is not a finite number.`);
    }
  });
  return vectors as number[][];
}

// Embeds texts, in batches. `ai` is only needed for the real model.
export async function embedWith(texts: string[], embedder: EmbedderName, ai?: AiBinding): Promise<number[][]> {
  if (texts.some((t) => t.trim() === "")) throw new Error("Cannot embed an empty text.");
  if (embedder === "test") return checkVectors(texts, texts.map(testEmbedText));
  if (!ai) throw new Error("The AI binding is missing, so the real embedding model cannot be called.");

  const all: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    const result = (await ai.run(MODEL, { text: batch })) as { data?: unknown } | null;
    all.push(...checkVectors(batch, result?.data));
  }
  return all;
}

// How a vector travels to Postgres: as text like "[0.1,0.2,...]", passed as a normal parameter
// and cast in the SQL, e.g. `$1::vector`. It is never joined into the SQL text.
export function toVectorText(vector: number[]): string {
  if (vector.length !== DIMENSIONS || !vector.every(Number.isFinite)) throw new Error("Not a valid 1,024-number vector.");
  return `[${vector.join(",")}]`;
}
