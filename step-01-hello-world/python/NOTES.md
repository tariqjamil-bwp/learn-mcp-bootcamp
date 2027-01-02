# Step 01 in Python (study twin)

A Python version of this step's server, so I can compare each idea with a language I know. **The TypeScript version in `../src/` is the one I deploy, test in Claude and ChatGPT, and submit.** This one runs only on my computer.

## Run it

```bash
cd step-01-hello-world/python
uv sync                    # creates .venv from uv.lock
uv run python server.py    # serves http://127.0.0.1:8788/mcp
uv run pytest -q           # 20 concurrent greet calls + bad-timezone error
```

## Side by side

| Idea | TypeScript (`../src/index.ts`) | Python (`server.py`) |
| --- | --- | --- |
| SDK | `@modelcontextprotocol/server` 2.4.0 | `mcp` 2.3.0 |
| Server object | `new McpServer({ name, version })` inside `createServer()`, a new one per request | one `MCPServer(...)` at module level; `stateless_http=True` gives each request a fresh transport |
| Serving `/mcp` | `createMcpHandler(createServer, { route: "/mcp" })` on Workers | `server.streamable_http_app(streamable_http_path="/mcp", stateless_http=True)` on uvicorn |
| Register a tool | `server.registerTool("greet", { description, inputSchema, outputSchema, annotations }, handler)` | `@server.tool(title=..., description=..., annotations=...)` on a function |
| Input schema | Zod: `z.string().trim().min(1).max(100)` | Pydantic: `Annotated[str, Field(min_length=1, max_length=100)]` |
| Optional input | `z.string().optional()`, then `timezone ?? "UTC"` | `str \| None = None`, then `timezone or "UTC"` |
| Output schema | `outputSchema: z.object({ greeting: z.string() })` | return type `-> Greeting` (a `BaseModel`) |
| Structured result | return `{ content, structuredContent }` yourself | the SDK builds both from the returned model |
| Recoverable error | return `{ isError: true, content: [...] }` | `raise ToolError("...")` |
| Read-only hint | `annotations: { readOnlyHint: true }` | `ToolAnnotations(readOnlyHint=True)` |
| Timezones | `Intl.DateTimeFormat(..., { timeZone })` | `zoneinfo.ZoneInfo(tz)` |
| Concurrent test | `Promise.all(names.map(...))` with Vitest in workerd | `asyncio.gather(*...)` with pytest and `httpx.ASGITransport` |

## What differs, and why

- **Where it runs.** TypeScript runs on Cloudflare Workers (V8 isolates, no server to manage). Python here runs on uvicorn on my machine. Python Workers exist (Pyodide), but this bootcamp doesn't use them.
- **Per-request server.** On Workers the bootcamp builds a new `McpServer` per request. In Python one server object is shared, which is safe only because the tools keep no data between calls.
- **Error text.** The Python SDK prefixes errors with "Error executing tool ...", and validation errors show Pydantic's message.
