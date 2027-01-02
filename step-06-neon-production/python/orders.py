"""Step 06, Python study twin: keyset paging and the transactional create_order
(src/sales-sql.ts LIST_ORDERS_SQL / CREATE_ORDER_SQL, src/sales.ts), on SQLite.

NOT deployed or submitted (TypeScript + Neon + Hyperdrive is the deliverable). The ideas:

  keyset paging  -> "everything older than the last row you saw", not OFFSET; no skips or repeats
                    when new orders arrive between pages. Cursor = (order_date, order_id).
  transaction    -> order + lines are written together or not at all (with db: ... commit/rollback)
  price copied   -> each line stores the catalogue price AT THAT MOMENT
  order_no made by the server, never typed by the model
  row-level security (step 06's big idea) is Postgres-only: here every statement filters org_id by hand.
  Note: SQLite has no RLS, which is exactly why the Postgres policy is the safety net, not the WHERE.
"""
from __future__ import annotations

import base64
import json
import sqlite3
import uuid
from datetime import date

import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from sales_sql_base import connect  # noqa: E402  (same schema as step 05, copied beside this file)


class OrderError(Exception):
    """A clear, recoverable message for the model (not an opaque crash)."""


def encode_cursor(order_date: str, order_id: int) -> str:
    return base64.urlsafe_b64encode(json.dumps([order_date, order_id]).encode()).decode()


def decode_cursor(cursor: str) -> tuple[str, int]:
    try:
        d, i = json.loads(base64.urlsafe_b64decode(cursor.encode()))
        date.fromisoformat(d)
        return d, int(i)
    except Exception:
        raise OrderError("Invalid cursor. Start again without a cursor.") from None


LIST_ORDERS = """
    SELECT o.order_id, o.order_no, o.order_date, cu.name AS customer,
           count(*) AS lines, sum(oi.quantity) AS units,
           round(sum(oi.quantity * oi.unit_price), 2) AS total
    FROM orders o
    JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = :org
      AND (:cust IS NULL OR instr(lower(cu.name), lower(:cust)) > 0)   -- plain "contains": % and _ are just characters
      AND (:c_date IS NULL OR (o.order_date, o.order_id) < (:c_date, :c_id))
    GROUP BY o.org_id, o.order_id
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT :lim"""


def list_orders(db: sqlite3.Connection, org_id: str, page_size: int = 10,
                customer: str | None = None, cursor: str | None = None) -> dict:
    page_size = max(1, min(page_size, 50))
    c_date, c_id = decode_cursor(cursor) if cursor else (None, None)
    rows = [dict(r) for r in db.execute(LIST_ORDERS, {"org": org_id, "cust": customer, "c_date": c_date,
                                                       "c_id": c_id, "lim": page_size + 1})]
    more = len(rows) > page_size       # fetch one extra row to know if another page exists
    rows = rows[:page_size]
    nxt = encode_cursor(rows[-1]["order_date"], rows[-1]["order_id"]) if more else None
    return {"orders": rows, "next_cursor": nxt}


def create_order(db: sqlite3.Connection, org_id: str, customer_email: str,
                 lines: list[dict], order_date: str | None = None) -> dict:
    """lines: [{"product": "Rice", "quantity": 2}]. All or nothing."""
    if not lines:
        raise OrderError("An order needs at least one line.")
    with db:  # one transaction: commits if the block ends, rolls back if anything raises
        cust = db.execute("SELECT customer_id, name FROM customers WHERE org_id=? AND lower(email)=lower(?)",
                          (org_id, customer_email)).fetchone()
        if not cust:
            raise OrderError(f"No customer with email {customer_email!r} in your company.")
        names = [l["product"].lower() for l in lines]
        found = {r["k"]: r for r in db.execute(
            f"SELECT lower(name) AS k, product_id, list_price FROM products WHERE org_id=? AND lower(name) IN "
            f"({','.join('?' * len(names))})", [org_id, *names])}
        missing = [n for n in names if n not in found]
        if missing:
            raise OrderError(f"Unknown products: {', '.join(missing)}. Nothing was saved.")
        order_no = "MCP-" + uuid.uuid4().hex[:8].upper()
        next_id = db.execute("SELECT coalesce(max(order_id),0)+1 FROM orders WHERE org_id=?", (org_id,)).fetchone()[0]
        db.execute("INSERT INTO orders VALUES (?,?,?,?,?)",
                   (org_id, next_id, order_no, cust["customer_id"], order_date or date.today().isoformat()))
        for l in lines:
            p = found[l["product"].lower()]
            db.execute("INSERT INTO order_items VALUES (?,?,?,?,?)",
                       (org_id, next_id, p["product_id"], l["quantity"], p["list_price"]))  # price copied now
    return {"order_id": next_id, "order_no": order_no, "customer": cust["name"]}
