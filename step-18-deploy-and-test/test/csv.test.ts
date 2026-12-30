import { describe, expect, it } from "vitest";
import { headerMatches, parseCsv, toBatches } from "../src/csv";

const rows = (text: string) => {
  const r = parseCsv(text);
  if ("problem" in r) throw new Error(r.problem);
  return r.rows;
};

describe("parseCsv", () => {
  it("reads plain lines, CRLF, and ignores blank lines and a trailing newline", () => {
    expect(rows("a,b\r\n1,2\n\n3,4\n")).toEqual([["a", "b"], ["1", "2"], ["3", "4"]]);
  });
  it("reads quoted cells with commas, doubled quotes and line breaks", () => {
    expect(rows('x,"Smith, Ana","say ""hi""","two\nlines"')).toEqual([["x", "Smith, Ana", 'say "hi"', "two\nlines"]]);
  });
  it("keeps empty cells, including a trailing one", () => {
    expect(rows("a@b.co,Widget,2,")).toEqual([["a@b.co", "Widget", "2", ""]]);
  });
  it("reports a quote that never closes instead of swallowing the rest of the file", () => {
    expect(parseCsv('a,"oops\n1,2')).toEqual({ problem: expect.stringContaining("never closes") });
  });
});

describe("header and batches", () => {
  it("accepts the exact header in any letter case, with a BOM, and refuses anything else", () => {
    expect(headerMatches(["customer_email", "product", "quantity", "order_date"])).toBe(true);
    expect(headerMatches(["\uFEFFCustomer_Email", " Product ", "QUANTITY", "order_date"])).toBe(true);
    expect(headerMatches(["product", "customer_email", "quantity", "order_date"])).toBe(false);
    expect(headerMatches(["customer_email", "product", "quantity"])).toBe(false);
  });
  it("numbers rows from 1 and splits them into batches of the given size", () => {
    const data = Array.from({ length: 7 }, (_, n) => [`r${n}`]);
    const batches = toBatches(data, 3);
    expect(batches.map((b) => b.map((r) => r.rowNo))).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    expect(batches[2]![0]!.fields).toEqual(["r6"]);
  });
});
