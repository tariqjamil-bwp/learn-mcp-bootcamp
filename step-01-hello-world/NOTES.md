# Step 01 notes: Hello World

**Live MCP URL:** https://learn-mcp-step-01.tj-yazman.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers with two read-only tools:

- `greet(name)`: returns "Hello, <name>! Welcome to Stockroom."
- `get_time(timezone?)`: the current time in an IANA timezone, UTC by default. An unknown timezone returns a clear error (`isError: true`).

Tested and working in Claude and ChatGPT on 2026-11-29 (screenshots: `claude.png`, `chatgpt.png`).

## How it works

- `src/index.ts`: `createMcpHandler(createServer)` is created once at module level and serves `/mcp`. `createServer()` builds a fresh `McpServer` for every request, so no request can see another's data.
- No request data is ever kept at module level. The stateless test proves it.

## Run, test, deploy

```bash
cd step-01-hello-world
npm install
npm run typecheck   # wrangler types && tsc (type errors only, runs nothing)
npm test            # Vitest inside workerd: 20 concurrent greets + bad timezone
npm run dev         # local server at http://localhost:8787/mcp
npm run deploy      # publish to Cloudflare
```

MCP Inspector (on this machine, `HOST` must be overridden):

```bash
HOST=localhost npx @modelcontextprotocol/inspector
```

Open the printed `http://localhost:6274?...` link, add `http://localhost:8787/mcp` as Streamable HTTP, connect, then **Tools**.

## Notes and deviations

- The step names `@cloudflare/vitest-pool-workers`, which is deprecated. I used its replacement, `@cloudflare/vitest-plugin` (`cloudflareTest()` in `vitest.config.ts`).
- The 2026-07-28 spec has no `initialize` handshake. Raw requests (curl, tests) must send `_meta` with `io.modelcontextprotocol/protocolVersion`, `clientCapabilities` and `clientInfo`, plus the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers. Real clients do this themselves.
- In tests, `exports.default.fetch()` sends no `Host` header, so the test sets `Host: localhost` (the handler rejects requests without one).
- Experiment: storing the name in a module-level `let` with an `await` in between made the concurrent test fail ("Customer 1" received "Customer 20"). That's the bug the stateless rule prevents.

