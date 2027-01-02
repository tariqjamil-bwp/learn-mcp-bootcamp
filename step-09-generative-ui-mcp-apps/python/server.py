"""Step 09 in Python: a screen (MCP App) for list_orders, for side-by-side study.

TypeScript (../src/widgets.ts and ../src/mcp.ts) does two separate things:
  1. registers a ui:// RESOURCE that serves HTML, and
  2. marks the TOOL with _meta.ui.resourceUri so the host knows which screen to show.
The tool returns data only. This file does the same two things with MCPServer.

No React here: the real widget is React compiled to one HTML file (../widgets/). Python has no
equivalent for that part, so a tiny hand-written page stands in for it.
"""

import contextvars
from typing import Annotated, Any

from mcp.server.mcpserver import MCPServer
from mcp_types import ToolAnnotations
from pydantic import BaseModel, Field

server = MCPServer("learn-mcp-step-09-python", version="1.0.0")

ORDERS_TABLE_URI = "ui://stockroom/orders-table.html"  # TS: ORDERS_TABLE_URI
ORDER_FORM_URI = "ui://stockroom/order-form.html"  # TS: ORDER_FORM_URI
APP_MIME_TYPE = "text/html;profile=mcp-app"  # TS: RESOURCE_MIME_TYPE

# TS: currentTenant() reads the company from the verified token. Here a ContextVar stands in for it.
# The tool never takes a company id as input.
CURRENT_ORG: contextvars.ContextVar[str] = contextvars.ContextVar("current_org")

# TS: Neon Postgres with row-level security. Here: two companies in a dict.
ORDERS: dict[str, list[dict[str, Any]]] = {
    "acme": [
        {
            "order_no": "A-1002",
            "order_date": "2026-12-02",
            "customer": "Karachi Foods",
            "total": 640.5,
        },
        {
            "order_no": "A-1001",
            "order_date": "2026-12-01",
            "customer": "Lahore Mart",
            "total": 120.0,
        },
    ],
    "zed": [
        {
            "order_no": "Z-9001",
            "order_date": "2026-12-03",
            "customer": "Zed Traders",
            "total": 99.0,
        },
    ],
}

READ_ONLY = ToolAnnotations(
    readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False
)

# TS: the built React bundle. It holds no company data: same page for every company.
PAGE = """<!doctype html><meta charset="utf-8"><div id="root">Loading orders...</div>
<script type="module">/* the real page would use the ext-apps App class here */</script>"""


class OrderPage(BaseModel):  # TS: outputSchema
    rowCount: int
    orders: list[dict[str, Any]]
    nextCursor: str | None = None


@server.tool(
    title="List orders",
    description=(
        "List the company's orders, newest first. In clients that can show screens, "
        "the result appears as an orders table. Read-only."
    ),
    annotations=READ_ONLY,
    meta={
        "ui": {"resourceUri": ORDERS_TABLE_URI}
    },  # TS: _meta: { ui: { resourceUri } }
)
def list_orders(
    limit: Annotated[int, Field(ge=1, le=50)] = 20,
) -> OrderPage:
    rows = ORDERS[CURRENT_ORG.get()][
        :limit
    ]  # the company comes from the context, never from input
    return OrderPage(rowCount=len(rows), orders=rows)


@server.resource(ORDERS_TABLE_URI, mime_type=APP_MIME_TYPE, name="Orders table")
def orders_table_page() -> str:  # TS: registerAppResource(...)
    return PAGE


@server.tool(
    title="Show the new-order form",
    description=(
        "Show an order form on screen. Saves nothing: only the form's button creates the order."
    ),
    annotations=READ_ONLY,
    meta={"ui": {"resourceUri": ORDER_FORM_URI}},
)
def new_order_form() -> dict[str, str]:
    # TS: the form's button calls create_order THROUGH THE HOST (app.callServerTool) in the browser.
    CURRENT_ORG.get()  # fail early if the caller has no company, like currentTenant() in TS
    return {"message": "The order form is on screen. No order has been created yet."}


@server.resource(ORDER_FORM_URI, mime_type=APP_MIME_TYPE, name="Order form")
def order_form_page() -> str:
    return PAGE


def create_app():
    return server.streamable_http_app(
        streamable_http_path="/mcp", stateless_http=True, json_response=True
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(create_app(), host="127.0.0.1", port=8789)
