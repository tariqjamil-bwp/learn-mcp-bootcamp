// Gets a READ-ONLY token for the evals, the way any MCP client does: OAuth with PKCE.
//   npm run evals:token  ->  opens a small web server on this computer, prints a link, you sign in and press Allow,
//   and the token is saved in .dev.vars.evals (git-ignored). It is never printed.
// The server must know this client first: run evals/eval-client.sql once (see evals/README.md).
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { ALLOWED_SCOPES, SERVER, tokenProblem } from "./server.ts";

const REDIRECT = "http://127.0.0.1:8976/callback";
// PKCE: we send only the HASH of a random secret now, and the secret itself when we swap the code for a token.
// Somebody who steals the code from the browser cannot use it without the secret.
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomBytes(16).toString("base64url"); // proves the answer belongs to the request we started

const link = `${SERVER}/api/auth/oauth2/authorize?${new URLSearchParams({
  response_type: "code", client_id: "stockroom-evals", redirect_uri: REDIRECT, scope: ALLOWED_SCOPES.join(" "),
  state, code_challenge: challenge, code_challenge_method: "S256", resource: `${SERVER}/mcp`,
})}`;

const web = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", REDIRECT);
  if (url.pathname !== "/callback") return void res.writeHead(404).end();
  const finish = (message: string, code: number) => {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(`${message}\nYou can close this tab.`);
    console.log(message);
    web.close();
    web.closeAllConnections();
    process.exitCode = code;
  };
  try {
    if (url.searchParams.get("state") !== state) return finish("This answer does not belong to this run. Start again.", 1);
    const authCode = url.searchParams.get("code");
    if (!authCode) return finish(`Sign-in was refused: ${url.searchParams.get("error") ?? "no code"}`, 1);
    const answer = await fetch(`${SERVER}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: authCode, redirect_uri: REDIRECT, client_id: "stockroom-evals", code_verifier: verifier, resource: `${SERVER}/mcp` }),
    });
    const body = (await answer.json()) as { access_token?: string; error?: string };
    if (!body.access_token) return finish(`No token: ${body.error ?? answer.status}`, 1);
    const problem = tokenProblem(body.access_token);
    if (problem) return finish(problem, 1);
    writeFileSync(".dev.vars.evals", `# Read-only token for npm run evals. Git-ignored. Expires after about an hour.\nEVAL_MCP_TOKEN=${body.access_token}\n`, { mode: 0o600 });
    finish("Read-only token saved in .dev.vars.evals.", 0);
  } catch (error) {
    finish(`Could not get a token: ${(error as Error).message}`, 1);
  }
});
web.listen(8976, "127.0.0.1", () => console.log(`Open this link in your browser, sign in and press Allow:\n\n${link}\n\nWaiting (Ctrl+C to stop) ...`));
