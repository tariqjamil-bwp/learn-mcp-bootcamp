// Two tiny pages for the OAuth connect flow: /sign-in and /consent.
// No framework. Everything that can come from a user or from a client (client name,
// scopes, error messages) is put on the page with `textContent`, never `innerHTML`,
// so it is always shown as plain text and cannot run as HTML or script.
// A Content-Security-Policy with a one-time nonce adds a second layer: only our own
// inline script and style can run, and the page can only talk to this same server.

function page(title: string, body: string, script: string): Response {
  const nonce = btoa(crypto.randomUUID());
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style nonce="${nonce}">
  body{font-family:system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1rem;color:#1a1a1a}
  label{display:block;margin:.8rem 0 .2rem}input{width:100%;padding:.5rem;box-sizing:border-box}
  button{margin:1rem .5rem 0 0;padding:.5rem 1rem;cursor:pointer}#msg{color:#b00020;margin-top:1rem}
  ul{padding-left:1.2rem}
</style></head><body>
<h1>${title}</h1>
${body}
<p id="msg" role="alert"></p>
<script nonce="${nonce}">${script}</script>
</body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
        "connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// Shared by both pages: the signed OAuth query that Better Auth put in the URL.
// It must be sent back unchanged as `oauth_query`; the server checks its signature.
const COMMON_JS = `
const msg = document.getElementById("msg");
const oauthQuery = location.search.slice(1);
async function post(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(oauthQuery ? { ...body, oauth_query: oauthQuery } : body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error_description || "Something went wrong (" + res.status + ").");
  return data;
}
// After success the server returns the next URL (back to the authorize step, or to the client).
function go(data, fallback) {
  if (data && data.url) location.href = data.url; else msg.style.color = "#1a7f37", msg.textContent = fallback;
}`;

export function signInPage(): Response {
  return page(
    "Sign in to Stockroom",
    `<label for="name">Name (sign up only)</label><input id="name" autocomplete="name">
<label for="email">Email</label><input id="email" type="email" autocomplete="email">
<label for="password">Password</label><input id="password" type="password" autocomplete="current-password">
<button id="in">Sign in</button><button id="up">Create account</button>`,
    `${COMMON_JS}
const val = (id) => document.getElementById(id).value;
async function run(path, body) {
  msg.textContent = "";
  try { go(await post(path, body), "Signed in. You can close this page."); }
  catch (e) { msg.style.color = "#b00020"; msg.textContent = e.message; }
}
document.getElementById("in").onclick = () => run("/api/auth/sign-in/email", { email: val("email"), password: val("password") });
document.getElementById("up").onclick = () =>
  run("/api/auth/sign-up/email", { name: val("name") || val("email"), email: val("email"), password: val("password") });`,
  );
}

export function consentPage(): Response {
  return page(
    "Allow access?",
    `<p><strong id="client">An app</strong> wants to use your Stockroom sales data. It asks for:</p>
<ul id="scopes"></ul>
<button id="allow">Allow</button><button id="deny">Deny</button>`,
    `${COMMON_JS}
const params = new URLSearchParams(location.search);
for (const scope of (params.get("scope") || "").split(" ").filter(Boolean)) {
  const li = document.createElement("li"); li.textContent = scope; document.getElementById("scopes").append(li);
}
// Show the client's name (it is text from the client, so textContent only).
fetch("/api/auth/oauth2/public-client?client_id=" + encodeURIComponent(params.get("client_id") || ""), { credentials: "same-origin" })
  .then((r) => r.json()).then((c) => { if (c && c.client_name) document.getElementById("client").textContent = c.client_name; })
  .catch(() => {});
async function answer(accept) {
  msg.textContent = "";
  try { go(await post("/api/auth/oauth2/consent", { accept }), accept ? "Allowed." : "Denied."); }
  catch (e) { msg.style.color = "#b00020"; msg.textContent = e.message; }
}
document.getElementById("allow").onclick = () => answer(true);
document.getElementById("deny").onclick = () => answer(false);`,
  );
}

// Shown after sign-in when the person belongs to more than one company: pick the one this
// connection will work in. The list comes from the signed-in session (never from the URL).
export function selectCompanyPage(): Response {
  return page(
    "Choose a company",
    `<p>You belong to more than one company. Which one should this connection work in?</p>
<div id="list"></div>
<p>This connection will see only that company's data. To use another one later, connect again.</p>`,
    `${COMMON_JS}
async function choose(organizationId) {
  msg.textContent = "";
  try {
    await post("/api/auth/organization/set-active", { organizationId });
    go(await post("/api/auth/oauth2/continue", { postLogin: true }), "Company chosen.");
  } catch (e) { msg.style.color = "#b00020"; msg.textContent = e.message; }
}
fetch("/api/auth/organization/list", { credentials: "same-origin" })
  .then((r) => r.json())
  .then((orgs) => {
    for (const org of Array.isArray(orgs) ? orgs : []) {
      const b = document.createElement("button");
      b.textContent = org.name; // company names are user text: textContent only
      b.onclick = () => choose(org.id);
      document.getElementById("list").append(b);
    }
  })
  .catch(() => { msg.textContent = "Could not load your companies. Sign in again."; });`,
  );
}
