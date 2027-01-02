"""Same schema as step 05 (copied, so each step stays self-contained)."""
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
