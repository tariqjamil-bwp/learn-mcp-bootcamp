"""Step 01 in Python: the same two tools as ../src/index.ts, for side-by-side study.

The TypeScript version is the one you deploy and submit. This one runs only on your
computer, so you can compare how each idea looks in a language you already know.
"""

from datetime import UTC, datetime
from typing import Annotated
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import BaseModel, Field

# TS: new McpServer({ name, version }). Here one server object is fine, because the
# tools keep no data between calls and stateless_http gives each request a fresh transport.
server = MCPServer("learn-mcp-step-01-python", version="1.0.0")

READ_ONLY = ToolAnnotations(
    readOnlyHint=True, destructiveHint=False, openWorldHint=False
)


class Greeting(BaseModel):  # TS: outputSchema: z.object({ greeting: z.string() })
    greeting: str


class TimeNow(BaseModel):
    timezone: str
    iso: str
    local: str


@server.tool(
    title="Greet someone",
    description="Return a short, friendly greeting for one person. Use when the user asks to say hello to someone by name.",
    annotations=READ_ONLY,
)
def greet(
    # TS: z.string().trim().min(1).max(100). Pydantic validates before the function runs.
    name: Annotated[
        str,
        Field(
            min_length=1,
            max_length=100,
            description="The person's name, for example 'Ayesha'.",
        ),
    ],
) -> Greeting:
    # Returning a model gives both text for the model and structuredContent.
    return Greeting(greeting=f"Hello, {name.strip()}! Welcome to Stockroom.")


@server.tool(
    title="Get the current time",
    description=(
        "Return the current date and time in one IANA timezone (for example 'Asia/Karachi' "
        "or 'Europe/London'). Defaults to UTC when no timezone is given."
    ),
    annotations=READ_ONLY,
)
def get_time(
    timezone: Annotated[
        str | None,
        Field(
            min_length=1,
            max_length=64,
            description="An IANA timezone name such as 'Asia/Karachi'. Leave out for UTC.",
        ),
    ] = None,
) -> TimeNow:
    tz_name = timezone or "UTC"
    try:
        tz = ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        # TS returns { isError: true, ... }; in Python a ToolError becomes that same result.
        raise ToolError(
            f'"{tz_name}" is not a valid IANA timezone. Try a name like "Asia/Karachi" or "UTC".'
        )
    now = datetime.now(UTC)
    return TimeNow(
        timezone=tz_name,
        iso=now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        local=now.astimezone(tz).strftime("%A, %d %B %Y at %H:%M:%S %Z"),
    )


def create_app():
    """The ASGI app serving /mcp (TS: createMcpHandler(createServer, { route: "/mcp" }))."""
    return server.streamable_http_app(
        streamable_http_path="/mcp", stateless_http=True, json_response=True
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(create_app(), host="127.0.0.1", port=8788)
