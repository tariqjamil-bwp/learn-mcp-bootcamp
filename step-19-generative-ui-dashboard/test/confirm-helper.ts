// Step 16: four tools ask for a confirmation before they act (src/confirm.ts). The older tests are about what the tools
// DO once confirmed, so they call through this helper, which answers the confirmation the way a user would:
// first call -> read the sealed token -> second call with the token and the word. Tests of the confirmation itself
// (test/confirm.test.ts) do not use it.
type Result = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, any> };

const PHRASES: Record<string, (args: Record<string, unknown>) => string> = {
  add_policy_document: () => "REPLACE",
  clear_draft: () => "CLEAR",
  approve_report: () => "APPROVE",
  remove_member: (args) => String(args.email),
};

export async function autoConfirm<W>(
  call: (name: string, args: Record<string, unknown>, who: W) => Promise<Result>,
  name: string,
  args: Record<string, unknown>,
  who: W,
): Promise<Result> {
  const first = await call(name, args, who);
  const token = first.structuredContent?.confirmationToken;
  if (!PHRASES[name] || first.isError || first.structuredContent?.needsConfirmation !== true || typeof token !== "string") return first;
  return call(name, { ...args, confirmationToken: token, confirmationText: PHRASES[name](args) }, who);
}
