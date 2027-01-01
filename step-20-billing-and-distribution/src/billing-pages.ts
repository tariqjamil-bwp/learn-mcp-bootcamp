// Step 20: three static pages that open OUTSIDE the chat. They hold no company data and no script, so they are the same for
// everybody and cannot be used to read or change anything. The checkout itself is Stripe's page, never ours.
import { PLANS, PLAN_IDS } from "./billing";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function html(title: string, body: string): Response {
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#1a1a1a;line-height:1.5}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:.5rem;text-align:left}code{background:#f2f2f2;padding:0 .25rem}</style></head>
<body><h1>${esc(title)}</h1>${body}</body></html>`;
  return new Response(page, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // No script, no outside content, cannot be framed.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function plansPage(): Response {
  const rows = PLAN_IDS.map((id) => {
    const p = PLANS[id];
    const price = p.priceCents === 0 ? "Free" : `$${(p.priceCents / 100).toFixed(0)} a month`;
    return `<tr><td>${esc(p.name)}</td><td>${price}</td><td>${p.monthlyUses}</td><td>${p.features.length ? "Bulk imports and sales reports" : "Everyday tools only"}</td></tr>`;
  }).join("");
  return html(
    "Stockroom Sales plans",
    `<p>Every company starts on Free. A "use" is one tool call; a bulk import costs 5 uses and a sales report costs 10 plus 5 for each month it covers. Uses start again on the first day of each month (UTC).</p>
<table><tr><th>Plan</th><th>Price</th><th>Uses a month</th><th>Includes</th></tr>${rows}</table>
<h2>How to upgrade</h2><p>A company admin asks the assistant to <b>upgrade the plan</b> (the <code>upgrade_plan</code> tool). It returns a secure Stripe page for that company. Payment happens on Stripe, never in the chat. This server is in Stripe <b>test mode</b>: use the test card 4242 4242 4242 4242.</p>`,
  );
}

export const billingSuccessPage = (): Response =>
  html("Payment received by Stripe", "<p>Thank you. Your plan changes when Stripe's confirmation reaches the server, usually within seconds. Go back to the chat and ask <b>what is my plan</b> to see it.</p>");

export const billingCancelledPage = (): Response => html("Checkout cancelled", "<p>Nothing was charged and the plan did not change. Go back to the chat to try again.</p>");
