"""Python twin of src/csv.ts + src/imports.ts (step 12). Study code, not deployed.

The Cloudflare Queue is a plain list here, the Neon tables are two sqlite tables, and the
"person is still a member" check reads a dict. The ideas are the same:
  producer  -> split rows into batches and put them on the queue
  consumer  -> re-check the person, then process each row ONCE (primary key = the guard)
"""
from __future__ import annotations

import csv
import io
import sqlite3
import uuid
from dataclasses import dataclass, field

HEADER = ["customer_email", "product", "quantity", "order_date"]
BATCH_SIZE = 50
MAX_ROWS = 2000


def parse_csv(text: str) -> list[list[str]]:
    # The stdlib reader does what src/csv.ts does by hand: quotes, "" escapes, CRLF.
    rows = [r for r in csv.reader(io.StringIO(text)) if r and any(c.strip() for c in r)]
    return rows


def header_matches(header: list[str]) -> bool:
    return [h.strip().lower().lstrip("\ufeff") for h in header] == HEADER


def to_batches(data_rows: list[list[str]], size: int = BATCH_SIZE) -> list[list[tuple[int, list[str]]]]:
    numbered = [(n + 1, fields) for n, fields in enumerate(data_rows)]
    return [numbered[i : i + size] for i in range(0, len(numbered), size)]


@dataclass
class World:
    """Everything the consumer may touch: the 'database', the queue, and who is a member."""

    db: sqlite3.Connection = field(default_factory=lambda: sqlite3.connect(":memory:"))
    queue: list[dict] = field(default_factory=list)
    members: set[tuple[str, str]] = field(default_factory=set)  # (org_id, user_id)
    customers: set[tuple[str, str]] = field(default_factory=set)  # (org_id, email)

    def __post_init__(self) -> None:
        self.db.executescript(
            """
            CREATE TABLE imports (org_id TEXT, import_id TEXT, started_by TEXT, total_rows INT,
                                  status TEXT DEFAULT 'active', PRIMARY KEY (org_id, import_id));
            CREATE TABLE import_rows (org_id TEXT, import_id TEXT, row_no INT, status TEXT, reason TEXT,
                                      PRIMARY KEY (org_id, import_id, row_no));
            CREATE TABLE orders (org_id TEXT, email TEXT, product TEXT, quantity INT);
            """
        )


def start_import(w: World, org_id: str, user_id: str, text: str) -> str:
    rows = parse_csv(text)
    if not rows or not header_matches(rows[0]):
        raise ValueError("The first line must be exactly: " + ",".join(HEADER))
    data = rows[1:]
    if not data or len(data) > MAX_ROWS:
        raise ValueError(f"Send between 1 and {MAX_ROWS} order rows.")
    import_id = str(uuid.uuid4())
    w.db.execute("INSERT INTO imports (org_id, import_id, started_by, total_rows) VALUES (?,?,?,?)", (org_id, import_id, user_id, len(data)))
    for batch in to_batches(data):
        w.queue.append({"org_id": org_id, "user_id": user_id, "import_id": import_id, "rows": batch})
    return import_id


def check_row(fields: list[str]) -> str | None:
    """None when fine, else a FIXED sentence (never a copy of the CSV text)."""
    if len(fields) != 4:
        return "The row does not have exactly 4 columns."
    email, product, qty, _date = (f.strip() for f in fields)
    if "@" not in email:
        return "customer_email is not a valid email address."
    if not product:
        return "product is empty."
    if not (qty.isdigit() and 1 <= int(qty) <= 1000):
        return "quantity must be a whole number from 1 to 1000."
    return None


def process_message(w: World, msg: dict) -> str:
    org, user, import_id = msg["org_id"], msg["user_id"], msg["import_id"]
    # 1. Authority at run time: is the person STILL a member? (Neon/D1 in the real code.)
    if (org, user) not in w.members:
        w.db.execute(
            "UPDATE imports SET status='refused' WHERE org_id=? AND import_id=? AND status='active'", (org, import_id)
        )
        return "refused"
    row = w.db.execute("SELECT status FROM imports WHERE org_id=? AND import_id=? AND started_by=?", (org, import_id, user)).fetchone()
    if row is None:
        return "dropped"  # not this company's / this person's import
    if row[0] != "active":
        return "skipped"
    # 2. One transaction per message: orders and markers commit together (the `with` block).
    with w.db:
        for row_no, fields in msg["rows"]:
            already = w.db.execute("SELECT 1 FROM import_rows WHERE org_id=? AND import_id=? AND row_no=?", (org, import_id, row_no)).fetchone()
            if already:
                continue  # idempotent: an earlier delivery finished this row
            problem = check_row(fields)
            if problem is None and (org, fields[0].strip()) not in w.customers:
                problem = "No customer with that email in your company."
            if problem:
                w.db.execute("INSERT INTO import_rows VALUES (?,?,?,'failed',?)", (org, import_id, row_no, problem))
            else:
                w.db.execute("INSERT INTO orders VALUES (?,?,?,?)", (org, fields[0].strip(), fields[1].strip(), int(fields[2])))
                w.db.execute("INSERT INTO import_rows VALUES (?,?,?,'done',NULL)", (org, import_id, row_no))
    return "processed"
