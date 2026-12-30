// Turns a policy text file into passages: one passage per numbered rule.
//
// File format (see policies/):
//   # Discounts          <- the title, a "#" line
//   1. Rule one.         <- one rule per line, numbered from 1 with no gaps
//   2. Rule two.
// The rule number is the passage's `line`, which is what an answer cites ("Discounts, rule 2").

export type Passage = { line: number; content: string };
export type PolicyDocument = { title: string; passages: Passage[] };

export const MAX_RULES = 200;
export const MAX_RULE_CHARS = 1000;

// Limits for a document an admin uploads through add_policy_document (a stricter set than the
// committed sample files). Why these numbers:
// - 50 rules = exactly one embedding batch (BATCH_SIZE in embed-core), so one upload makes ONE call
//   to Workers AI. The Workers Free plan allows 50 subrequests per request.
// - 50 rules x 1,024 numbers each is about 51,000 numbers to turn into text and send to Postgres in
//   one statement. That stays small against the Free plan's 10 ms of CPU per request.
// - 500 characters per rule keeps each passage well inside the embedding model's input size.
// - 20,000 characters in all is room for 50 reasonably long rules, and stops a huge paste early.
export const UPLOAD_LIMITS = { maxChars: 20_000, maxRules: 50, maxRuleChars: 500 } as const;

export type SplitLimits = { maxRules?: number; maxRuleChars?: number };

export function splitRules(text: string, limits: SplitLimits = {}): PolicyDocument {
  const maxRules = limits.maxRules ?? MAX_RULES;
  const maxRuleChars = limits.maxRuleChars ?? MAX_RULE_CHARS;
  let title = "";
  const passages: Passage[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    if (line.startsWith("#")) {
      if (!title) title = line.replace(/^#+\s*/, "");
      continue;
    }
    const match = /^(\d+)\.\s+(.+)$/.exec(line);
    if (!match) throw new Error(`Not a numbered rule ("1. text"): ${line.slice(0, 60)}`);
    const number = Number(match[1]);
    if (number !== passages.length + 1) throw new Error(`Rule numbers must go 1, 2, 3 with no gaps; found ${number} after ${passages.length}.`);
    const content = match[2]!;
    if (content.length > maxRuleChars) throw new Error(`Rule ${number} is longer than ${maxRuleChars} characters. Shorten it or split it into two rules.`);
    passages.push({ line: number, content });
  }
  if (passages.length === 0) throw new Error("The document has no rules.");
  if (passages.length > maxRules) throw new Error(`The document has more than ${maxRules} rules. Split it into two documents.`);
  return { title: title || "Untitled", passages };
}

// What gets embedded for a product: its name and category. (The products table has no description
// column yet, so these two are all there is to describe it.)
export function productText(name: string, category: string): string {
  return `${name} (${category})`;
}

// A short, stable id for a document, made from its title: "Returns Policy!" -> "returns-policy".
// Accents are removed ("Crédit" -> "credit"). Returns "" when the title has no Latin letter or digit
// (only symbols, or only Urdu script): the caller must refuse that, not invent an id.
export function titleToSlug(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}
