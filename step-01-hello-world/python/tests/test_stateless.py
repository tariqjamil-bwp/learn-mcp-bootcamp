"""Python twin of ../test/stateless.test.ts: 20 concurrent greet calls, each gets its own name."""

import asyncio

import httpx

from server import create_app

META = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": {"name": "pytest", "version": "1.0.0"},
}


async def call_tool(client: httpx.AsyncClient, id_: int, name: str, args: dict) -> dict:
    res = await client.post(
        "/mcp",
        headers={
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": name,
        },
        json={
            "jsonrpc": "2.0",
            "id": id_,
            "method": "tools/call",
            "params": {"_meta": META, "name": name, "arguments": args},
        },
    )
    assert res.status_code == 200, res.text
    return res.json()


async def run_concurrent_and_error_checks() -> None:
    app = create_app()
    # The app's lifespan starts the session manager, like the Workers runtime starting the handler.
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://127.0.0.1:8788"
        ) as client:
            names = [f"Customer {i + 1}" for i in range(20)]
            # TS: Promise.all(names.map(...))  ==  Python: asyncio.gather(*...)
            results = await asyncio.gather(
                *(
                    call_tool(client, i + 1, "greet", {"name": n})
                    for i, n in enumerate(names)
                )
            )
            for body, n in zip(results, names):
                assert (
                    body["result"]["structuredContent"]["greeting"]
                    == f"Hello, {n}! Welcome to Stockroom."
                )

            bad = await call_tool(client, 99, "get_time", {"timezone": "Mars/Base"})
            assert bad["result"]["isError"] is True
            assert "not a valid IANA timezone" in bad["result"]["content"][0]["text"]


def test_stateless_and_errors() -> None:
    asyncio.run(run_concurrent_and_error_checks())
