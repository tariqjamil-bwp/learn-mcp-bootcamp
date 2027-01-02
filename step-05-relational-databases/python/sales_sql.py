"""Step 05, Python study twin: the sales schema and the fixed business questions
(src/questions.ts, src/sales-sql.ts), on SQLite so you can run it with nothing installed.

NOT deployed or submitted (the TypeScript + Neon Postgres is the deliverable). The ideas:

  normalized tables   -> customers, categories, products, orders, order_items (3NF)
  org_id everywhere   -> every JOIN also matches org_id, so another company's row can't be reached
  fixed SQL + params  -> the caller picks a QUESTION NAME; values go in as ? parameters, never as text
  flat spreadsheet    -> flat_sales, where one customer can have two cities (the update anomaly)

Postgres differences you will notice: $1 becomes ?, to_char(date_trunc(..)) becomes strftime.
"""
from __future__ import annotations

import sqlite3

SCHEMA = """
CREATE TABLE customers  (org_id TEXT, customer_id INTEGER, name TEXT, email TEXT, city TEXT,
                         PRIMARY KEY (org_id, customer_id));
CREATE TABLE categories (org_id TEXT, category_id INTEGER, name TEXT, PRIMARY KEY (org_id, category_id));
CREATE TABLE products   (org_id TEXT, product_id INTEGER, category_id INTEGER, name TEXT, list_price REAL,
                         PRIMARY KEY (org_id, product_id));
CREATE TABLE orders     (org_id TEXT, order_id INTEGER, order_no TEXT, customer_id INTEGER, order_date TEXT,
                         PRIMARY KEY (org_id, order_id));
-- unit_price is COPIED onto the line: a later catalogue price change must not rewrite old orders
CREATE TABLE order_items(org_id TEXT, order_id INTEGER, product_id INTEGER, quantity INTEGER, unit_price REAL,
                         PRIMARY KEY (org_id, order_id, product_id));
CREATE TABLE flat_sales (order_no TEXT, order_date TEXT, customer_name TEXT, customer_email TEXT,
                         customer_city TEXT, product_name TEXT, quantity INTEGER, unit_price REAL);
"""


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.executescript(SCHEMA)
    return db


# Every query: $1 is the caller's company (org), ? order: org, from, to, limit.
IN_RANGE = "(? IS NULL OR o.order_date >= ?) AND (? IS NULL OR o.order_date <= ?)"

QUESTIONS: dict[str, str] = {
    "monthly_revenue": f"""
        SELECT strftime('%Y-%m', o.order_date) AS month,
               round(sum(oi.quantity * oi.unit_price), 2) AS revenue,
               count(DISTINCT o.order_id) AS orders
        FROM orders o
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = ? AND {IN_RANGE}
        GROUP BY 1 ORDER BY 1""",
    "top_products": f"""
        SELECT pr.name AS product, c.name AS category, sum(oi.quantity) AS units,
               round(sum(oi.quantity * oi.unit_price), 2) AS revenue
        FROM orders o
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        JOIN products pr ON pr.org_id = oi.org_id AND pr.product_id = oi.product_id
        JOIN categories c ON c.org_id = pr.org_id AND c.category_id = pr.category_id
        WHERE o.org_id = ? AND {IN_RANGE}
        GROUP BY pr.name, c.name ORDER BY revenue DESC, product LIMIT ?""",
    "best_customers": f"""
        SELECT cu.name AS customer, cu.city, count(DISTINCT o.order_id) AS orders,
               round(sum(oi.quantity * oi.unit_price), 2) AS revenue
        FROM orders o
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
        WHERE o.org_id = ? AND {IN_RANGE}
        GROUP BY cu.name, cu.city ORDER BY revenue DESC, customer LIMIT ?""",
    "products_never_sold": """
        SELECT pr.name AS product, c.name AS category, pr.list_price
        FROM products pr
        JOIN categories c ON c.org_id = pr.org_id AND c.category_id = pr.category_id
        WHERE pr.org_id = ?
          AND NOT EXISTS (SELECT 1 FROM order_items oi
                          WHERE oi.org_id = pr.org_id AND oi.product_id = pr.product_id)
        ORDER BY pr.name LIMIT ?""",
}


def ask(db: sqlite3.Connection, name: str, org_id: str, date_from: str | None = None,
        date_to: str | None = None, limit: int = 5) -> list[dict]:
    """The model only supplies a NAME and plain values. Unknown names are refused."""
    if name not in QUESTIONS:
        raise ValueError(f"Unknown question {name!r}. Choose one of: {', '.join(QUESTIONS)}")
    if name == "products_never_sold":
        params: list = [org_id, limit]            # takes no date range
    else:
        params = [org_id, date_from, date_from, date_to, date_to]
        if name != "monthly_revenue":             # the two ranking questions also take a row limit
            params.append(limit)
    return [dict(r) for r in db.execute(QUESTIONS[name], params)]


# ---- the flat spreadsheet problem (compare_designs) ------------------------------------
FLAT_CUSTOMERS_WITH_SEVERAL_CITIES = """
    SELECT customer_name AS customer, group_concat(DISTINCT customer_city) AS cities
    FROM flat_sales GROUP BY customer_email, customer_name
    HAVING count(DISTINCT customer_city) > 1 ORDER BY customer_name"""


def flat_anomalies(db: sqlite3.Connection) -> list[dict]:
    return [dict(r) for r in db.execute(FLAT_CUSTOMERS_WITH_SEVERAL_CITIES)]
