// A small CSV reader for bulk_import_orders. Pure code: no Worker, no database, easy to test.
// Handles quoted cells ("Smith, Ana"), doubled quotes ("") and CRLF line ends.
// Python picture: csv.reader(io.StringIO(text)). We write our own so the limits are ours.

export type CsvResult = { rows: string[][] } | { problem: string };

export function parseCsv(text: string): CsvResult {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  const endCell = () => { row.push(cell); cell = ""; };
  const endRow = () => {
    endCell();
    // A completely blank line is skipped (a trailing newline makes one).
    if (!(row.length === 1 && row[0]!.trim() === "")) rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") endCell();
    else if (c === "\n") endRow();
    else if (c === "\r") { /* part of \r\n: ignored */ }
    else cell += c;
    i += 1;
  }
  if (quoted) return { problem: "The CSV has a quoted cell that never closes. Check the quotes and try again." };
  if (cell !== "" || row.length > 0) endRow();
  return { rows };
}

// The columns bulk_import_orders expects, in this order. One row is one order with one product line.
export const IMPORT_HEADER = ["customer_email", "product", "quantity", "order_date"] as const;

export function headerMatches(header: string[]): boolean {
  return header.length === IMPORT_HEADER.length && header.every((h, n) => h.trim().toLowerCase().replace(/^\uFEFF/, "") === IMPORT_HEADER[n]);
}

// Splits the data rows into batches. Row numbers start at 1 for the first data row (the line under the header).
export type NumberedRow = { rowNo: number; fields: string[] };
export function toBatches(dataRows: string[][], size: number): NumberedRow[][] {
  const numbered = dataRows.map((fields, n) => ({ rowNo: n + 1, fields }));
  const batches: NumberedRow[][] = [];
  for (let at = 0; at < numbered.length; at += size) batches.push(numbered.slice(at, at + size));
  return batches;
}
