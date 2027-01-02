"""Python twin of ../test/widgets.test.ts."""

import asyncio

import httpx

import server

META = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": {"name": "pytest", "version": "1.0.0"},
}


async def rpc(client: httpx.AsyncClient, method: str, params: dict) -> dict:
    name = params.get("name") or params.get("uri")
    headers = {
        "Accept": "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": method,
    }
    if name:
        headers["Mcp-Name"] = name
    res = await client.post(
        "/mcp",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": {"_meta": META, **params},
        },
    )
    assert res.status_code == 200, res.text
    return res.json()["result"]


async def scenario() -> None:
    app = server.create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://127.0.0.1:8789"
        ) as c:
            tools = (await rpc(c, "tools/list", {}))["tools"]
            tool = next(t for t in tools if t["name"] == "list_orders")
            assert tool["_meta"]["ui"]["resourceUri"] == server.ORDERS_TABLE_URI

            form = next(x for x in tools if x["name"] == "new_order_form")
            assert form["_meta"]["ui"]["resourceUri"] == server.ORDER_FORM_URI
            server.CURRENT_ORG.set("acme")
            said = await rpc(
                c, "tools/call", {"name": "new_order_form", "arguments": {}}
            )
            assert (
                "No order has been created yet" in said["structuredContent"]["message"]
            )

            page = await rpc(c, "resources/read", {"uri": server.ORDERS_TABLE_URI})
            assert page["contents"][0]["mimeType"] == server.APP_MIME_TYPE

            # Tenant check: each company sees only its own orders; the page is the same for both.
            server.CURRENT_ORG.set("acme")
            acme = await rpc(c, "tools/call", {"name": "list_orders", "arguments": {}})
            server.CURRENT_ORG.set("zed")
            zed = await rpc(c, "tools/call", {"name": "list_orders", "arguments": {}})
            assert {o["order_no"] for o in acme["structuredContent"]["orders"]} == {
                "A-1002",
                "A-1001",
            }
            assert [o["order_no"] for o in zed["structuredContent"]["orders"]] == [
                "Z-9001"
            ]


def test_screen_and_tenant_isolation() -> None:
    asyncio.run(scenario())
