"""Python twin of ../test/notes.test.ts."""

import asyncio
from pathlib import Path

import httpx

import server

META = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": {"name": "pytest", "version": "1.0.0"},
}


async def call(client: httpx.AsyncClient, name: str, args: dict) -> dict:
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
            "id": 1,
            "method": "tools/call",
            "params": {"_meta": META, "name": name, "arguments": args},
        },
    )
    assert res.status_code == 200, res.text
    return res.json()["result"]


async def scenario() -> None:
    app = server.create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://127.0.0.1:8788"
        ) as c:
            created = await call(
                c,
                "create_note",
                {
                    "customer": "Karachi Foods",
                    "text": "Price list Friday",
                    "followUpOn": "2026-12-04",
                },
            )
            note_id = created["structuredContent"]["id"]
            listed = await call(c, "list_notes", {"customer": "karachi"})
            assert note_id in [n["id"] for n in listed["structuredContent"]["notes"]]
            got = await call(c, "get_note", {"id": note_id})
            assert got["structuredContent"]["followUpOn"] == "2026-12-04"
            assert (await call(c, "delete_note", {"id": note_id}))[
                "structuredContent"
            ] == {"deleted": True, "id": note_id}
            gone = await call(c, "get_note", {"id": note_id})
            assert (
                gone["isError"] is True
                and "Call list_notes" in gone["content"][0]["text"]
            )
            bad = await call(
                c,
                "create_note",
                {"customer": "X", "text": "y", "followUpOn": "next Friday"},
            )
            assert bad["isError"] is True


def test_notes(tmp_path: Path) -> None:
    server.STORE.path = tmp_path / "notes.json"  # fresh store per test run
    asyncio.run(scenario())
