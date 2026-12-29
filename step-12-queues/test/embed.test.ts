// Embeddings (src/embed-core.ts), the test embedder, and the rule splitter (src/policy-text.ts).
// No network and no real model: the AI binding is a small fake.
import { describe, expect, it, vi } from "vitest";
import { BATCH_SIZE, DIMENSIONS, MODEL, chooseEmbedder, embedWith, testEmbedText, toVectorText } from "../src/embed-core";
import { productText, splitRules } from "../src/policy-text";

const vec = (fill = 0.5) => new Array<number>(DIMENSIONS).fill(fill);
// A fake AI binding that answers like the real one: { data: number[][] }, one vector per text.
const fakeAi = (answer: (texts: string[]) => unknown) => ({ run: vi.fn(async (_model: string, input: { text: string[] }) => answer(input.text)) });

describe("embedWith (the real model path)", () => {
  it("calls bge-m3 and returns one 1,024-number vector per text", async () => {
    const ai = fakeAi((texts) => ({ data: texts.map(() => vec()) }));
    const out = await embedWith(["a", "b"], "real", ai);
    expect(out).toHaveLength(2);
    expect(out[0]).toHaveLength(1024);
    expect(ai.run).toHaveBeenCalledWith(MODEL, { text: ["a", "b"] });
  });

  it("rejects a vector of the wrong length", async () => {
    const ai = fakeAi(() => ({ data: [new Array(768).fill(0.1)] }));
    await expect(embedWith(["a"], "real", ai)).rejects.toThrow(/768 numbers; expected 1024/);
  });

  it("rejects a response with a missing vector (fewer vectors than texts)", async () => {
    const ai = fakeAi(() => ({ data: [vec()] }));
    await expect(embedWith(["a", "b"], "real", ai)).rejects.toThrow(/1 vectors for 2 texts/);
  });

  it("rejects a response with no data at all", async () => {
    await expect(embedWith(["a"], "real", fakeAi(() => ({})))).rejects.toThrow(/no vectors/);
    await expect(embedWith(["a"], "real", fakeAi(() => null))).rejects.toThrow(/no vectors/);
  });

  it("rejects NaN, Infinity and non-numbers", async () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, "0.5" as unknown as number]) {
      const v = vec();
      v[10] = bad;
      await expect(embedWith(["a"], "real", fakeAi(() => ({ data: [v] })))).rejects.toThrow(/not a finite number/);
    }
  });

  it("sends texts in batches no bigger than BATCH_SIZE, and keeps the order", async () => {
    const texts = Array.from({ length: BATCH_SIZE * 2 + 3 }, (_, i) => `text ${i}`);
    // Each text's first number is its index, so we can see that the order survived.
    const ai = fakeAi((batch) => ({ data: batch.map((t) => vec(Number(t.split(" ")[1]))) }));
    const out = await embedWith(texts, "real", ai);
    expect(ai.run).toHaveBeenCalledTimes(3);
    for (const [, input] of ai.run.mock.calls) expect(input.text.length).toBeLessThanOrEqual(BATCH_SIZE);
    expect(out.map((v) => v[0])).toEqual(texts.map((_, i) => i));
  });

  it("refuses empty text and a missing AI binding", async () => {
    await expect(embedWith(["  "], "real", fakeAi(() => ({ data: [vec()] })))).rejects.toThrow(/empty text/);
    await expect(embedWith(["a"], "real")).rejects.toThrow(/AI binding is missing/);
  });
});

describe("chooseEmbedder", () => {
  it("defaults to the real model, accepts test, and rejects anything else", () => {
    expect(chooseEmbedder(undefined)).toBe("real");
    expect(chooseEmbedder("")).toBe("real");
    expect(chooseEmbedder("test")).toBe("test");
    expect(() => chooseEmbedder("Test")).toThrow(/EMBEDDER/);
    expect(() => chooseEmbedder("real")).toThrow(/EMBEDDER/);
  });
});

describe("the test embedder", () => {
  it("gives the same vector for the same text", () => {
    expect(testEmbedText("Discounts above 15% need approval")).toEqual(testEmbedText("Discounts above 15% need approval"));
  });

  it("makes 1,024 finite numbers of length 1", () => {
    const v = testEmbedText("returns within thirty days");
    expect(v).toHaveLength(1024);
    expect(v.every(Number.isFinite)).toBe(true);
    expect(Math.sqrt(v.reduce((s, x) => s + x * x, 0))).toBeCloseTo(1, 6);
  });

  it("puts texts that share words closer than texts that share none", () => {
    const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);
    const q = testEmbedText("discount limit for new customers");
    expect(dot(q, testEmbedText("the discount limit is fifteen percent"))).toBeGreaterThan(dot(q, testEmbedText("refunds are paid in store credit")));
  });

  it("works through embedWith without an AI binding, and gives a valid vector even for symbols only", async () => {
    const [a, b] = await embedWith(["hello world", "!!!"], "test");
    expect(a).toEqual(testEmbedText("hello world"));
    expect(b).toHaveLength(1024);
  });
});

describe("toVectorText", () => {
  it("writes [n,n,...] for a pg parameter", () => {
    expect(toVectorText(vec(0.25))).toBe(`[${new Array(1024).fill(0.25).join(",")}]`);
  });
  it("refuses a vector that is the wrong length or not finite", () => {
    expect(() => toVectorText([1, 2, 3])).toThrow();
    const v = vec();
    v[0] = Number.NaN;
    expect(() => toVectorText(v)).toThrow();
  });
});

describe("splitRules", () => {
  it("makes one passage per numbered rule, with the title", () => {
    const doc = splitRules("# Returns policy\n\n1. First rule.\n2. Second rule, with a comma.\r\n3. Third.\n");
    expect(doc.title).toBe("Returns policy");
    expect(doc.passages).toEqual([
      { line: 1, content: "First rule." },
      { line: 2, content: "Second rule, with a comma." },
      { line: 3, content: "Third." },
    ]);
  });

  it("rejects text that is not a numbered rule", () => {
    expect(() => splitRules("# T\n1. ok\nand then a loose sentence")).toThrow(/Not a numbered rule/);
  });

  it("rejects gaps, repeats and a wrong start in the numbering", () => {
    expect(() => splitRules("1. a\n3. b")).toThrow(/no gaps/);
    expect(() => splitRules("1. a\n1. b")).toThrow(/no gaps/);
    expect(() => splitRules("2. a")).toThrow(/no gaps/);
  });

  it("rejects an empty document and an over-long rule", () => {
    expect(() => splitRules("# Only a title")).toThrow(/no rules/);
    expect(() => splitRules(`1. ${"x".repeat(1001)}`)).toThrow(/longer than/);
  });

  it("describes a product by its name and category", () => {
    expect(productText("Ice box", "Cold storage")).toBe("Ice box (Cold storage)");
  });
});
