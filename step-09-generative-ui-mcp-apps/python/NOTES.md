# Step 09 in Python (study twin)

Local only. The TypeScript in `../src/` and `../widgets/` is what I deploy and submit.

```bash
cd step-09-generative-ui-mcp-apps/python
uv sync && uv run pytest -q
uv run python server.py   # http://127.0.0.1:8789/mcp
```

| Idea | TypeScript | Python |
| --- | --- | --- |
| Link a tool to a screen | `registerAppTool(server, "list_orders", { _meta: { ui: { resourceUri } } }, ...)` | `@server.tool(meta={"ui": {"resourceUri": URI}})` |
| Serve the screen | `registerAppResource(server, name, uri, {}, read)` | `@server.resource(URI, mime_type=APP_MIME_TYPE)` |
| MCP Apps media type | `RESOURCE_MIME_TYPE` (`text/html;profile=mcp-app`) | the same string |
| Company for this request | `currentTenant()` from the verified token | `CURRENT_ORG` ContextVar |
| Data | Neon Postgres, forced row-level security | a dict per company |
| The screen itself | React, built by Vite into one HTML file (`../widgets/`) | no equivalent: a tiny HTML string stands in |
| Widget calls a tool back | `app.callServerTool(...)` in the browser | browser-side only, no Python equivalent |
