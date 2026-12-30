-- STAGING ONLY. Registers the live isolation check (tests/live/isolation.ts) as an OAuth client of the staging server.
-- Unlike stockroom-evals it may ask for all three scopes, because the check saves a setting. That is why it must never
-- exist on production. What keeps it harmless on staging:
--   * redirectUris: this machine / the CI runner only (127.0.0.1), and PKCE is required;
--   * it is a public client: there is no client secret to leak;
--   * staging holds test companies only (its own D1 and its own Neon branch).
-- __BASE_URL__ is replaced by scripts/eval-client.mjs. Run it after the staging server has answered one request.
INSERT OR REPLACE INTO "oauthClient" ("id", "clientId", "name", "redirectUris", "scopes", "tokenEndpointAuthMethod", "applicationType", "grantTypes", "responseTypes", "requirePKCE", "disabled", "skipConsent", "createdAt", "updatedAt") VALUES ('stockroom-live-test', 'stockroom-live-test', 'Stockroom live isolation check (staging only)', '["http://127.0.0.1:8977/callback"]', '["openid","sales:read","sales:write","company:admin"]', 'none', 'native', '["authorization_code"]', '["code"]', 1, 0, 0, datetime('now'), datetime('now'));
INSERT OR REPLACE INTO "oauthClientResource" ("id", "clientId", "resourceId", "createdAt") VALUES ('stockroom-live-test-step-18', 'stockroom-live-test', '__BASE_URL__/mcp', datetime('now'));
