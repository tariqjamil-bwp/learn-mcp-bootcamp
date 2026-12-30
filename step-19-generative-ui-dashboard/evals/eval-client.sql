-- Registers the eval script as an OAuth client of this server (run once, see evals/README.md).
-- Real apps (Claude, ChatGPT) identify themselves with a public metadata URL. A script on your own machine has none,
-- so it gets a row here instead. What keeps it harmless:
--   * scopes: sales:read only. The server refuses every write tool for its tokens, so an eval can never change data.
--   * redirectUris: this machine only (127.0.0.1), and PKCE is required, so nobody else can finish the sign-in.
--   * it is a public client: there is no client secret to leak.
INSERT OR REPLACE INTO "oauthClient" ("id", "clientId", "name", "redirectUris", "scopes", "tokenEndpointAuthMethod", "applicationType", "grantTypes", "responseTypes", "requirePKCE", "disabled", "skipConsent", "createdAt", "updatedAt") VALUES ('stockroom-evals', 'stockroom-evals', 'Stockroom evals (read only)', '["http://127.0.0.1:8976/callback"]', '["openid","sales:read"]', 'none', 'native', '["authorization_code"]', '["code"]', 1, 0, 0, datetime('now'), datetime('now'));
-- Allows that client to ask for tokens for ONE server. __BASE_URL__ is replaced by scripts/eval-client.mjs with the address of the
-- environment you are registering it in (staging or production), so a token for one is refused by the other and by every other step.
-- If this line fails with a FOREIGN KEY error, open the live /mcp address once first: the server registers itself on its first request.
INSERT OR REPLACE INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt") VALUES ('stockroom-evals-step-19', 'stockroom-evals', '__BASE_URL__/mcp', datetime('now'));
