"""Python twin of src/reports.ts (step 13). Study code, not deployed.

A Cloudflare Workflow is a function whose every step is saved by name. Here the saving is a dict
(`Journal.saved`); at Cloudflare it is durable storage. Same idea, same rules:
  * a step whose name is already saved returns the saved answer and does NOT run again
  * a step that raises is tried again (up to `retries` times)
  * wait_for_event parks the run until someone sends an event (or a timeout)
  * code OUTSIDE steps may run again after a crash, so it must only use saved step results
The Neon tables are one sqlite table, and "is still an admin" reads a dict (D1 at Cloudflare).
"""
from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from dataclasses import dataclass, field


class Timeout(Exception):
    """No approval arrived in time (waitForEvent's timeout)."""


@dataclass
class Journal:
    """The durable part of one run: saved step results, and events that arrived."""

    saved: dict[str, object] = field(default_factory=dict)
    ran: list[str] = field(default_factory=list)  # steps whose code really executed
    events: dict[str, list[dict]] = field(default_factory=lambda: defaultdict(list))

    def step(self, name: str, fn, retries: int = 4):
        if name in self.saved:  # finished before: skip the work, return the saved answer
            return json.loads(json.dumps(self.saved[name]))
        for attempt in range(retries + 1):
            try:
                self.ran.append(name)
                result = fn()
                # Saved only AFTER fn finished. If we crash between "fn wrote to the database" and
                # "saved", the step runs again, so fn must be safe to run twice (idempotent).
                self.saved[name] = json.loads(json.dumps(result))
                return result
            except Exception:
                if attempt == retries:
                    raise

    def wait_for_event(self, name: str, event_type: str, on_wait=None):
        if name in self.saved:
            return self.saved[name]
        if on_wait:
            on_wait()  # the world moves on while the run is parked (someone is demoted...)
        queue = self.events[event_type]
        if not queue:
            raise Timeout(event_type)
        self.saved[name] = queue.pop(0)
        return self.saved[name]


@dataclass
class World:
    """The database, the company's members, and the run's journal."""

    db: sqlite3.Connection = field(default_factory=lambda: sqlite3.connect(":memory:"))
    roles: dict[tuple[str, str], str] = field(default_factory=dict)  # (org, user) -> "admin" | "member"

    def __post_init__(self):
        self.db.executescript(
            """
            CREATE TABLE orders (org_id TEXT, order_id INTEGER, order_date TEXT, product TEXT, customer TEXT, cents INTEGER);
            CREATE TABLE reports (org_id TEXT, report_id TEXT, status TEXT, summary TEXT, approved_by TEXT, reason TEXT,
                                  PRIMARY KEY (org_id, report_id));
            """
        )


def merge(year: int, partials: list[dict]) -> dict:
    """Pure: same partials in, same report out (so it may run outside a step). Money is whole cents."""
    months = {f"{year}-{m:02d}": 0 for m in range(1, 13)}
    products: dict[str, int] = defaultdict(int)
    customers: dict[str, int] = defaultdict(int)
    for p in partials:
        for key, cents in p["months"].items():
            months[key] += cents
        for key, cents in p["products"].items():
            products[key] += cents
        for key, cents in p["customers"].items():
            customers[key] += cents
    top = lambda d: sorted(d.items(), key=lambda kv: (-kv[1], kv[0]))[:10]  # noqa: E731
    return {
        "year": year,
        "revenue": sum(months.values()) / 100,
        "by_month": {k: v / 100 for k, v in months.items()},
        "top_products": [(k, v / 100) for k, v in top(products)],
        "top_customers": [(k, v / 100) for k, v in top(customers)],
    }


def run_report(world: World, journal: Journal, org: str, starter: str, report_id: str, year: int, page_size=500, on_wait=None) -> str:
    db = world.db

    def run_sql(sql: str, *args) -> bool:  # a step must return something saveable, never a database cursor
        db.execute(sql, args)
        return True

    def is_role(user: str, *roles: str) -> bool:  # authority is read NOW, from "D1"
        return world.roles.get((org, user)) in roles

    if not journal.step("check starter", lambda: is_role(starter, "admin", "member")):
        journal.step("refuse at start", lambda: run_sql("UPDATE reports SET status='refused' WHERE org_id=? AND report_id=?", org, report_id))
        return "refused"

    lo, hi = f"{year}-01-01", f"{year + 1}-01-01"

    def plan():
        total, max_id = db.execute("SELECT count(*), coalesce(max(order_id), 0) FROM orders WHERE org_id=? AND order_date>=? AND order_date<?", (org, lo, hi)).fetchone()
        return {"pages": -(-total // page_size), "max_id": max_id}

    p = journal.step("plan", plan)
    partials, after = [], 0
    for page in range(1, p["pages"] + 1):  # keyset paging: "orders after the last id I saw"

        def read_page(after=after):
            rows = db.execute(
                "SELECT order_id, order_date, product, customer, cents FROM orders WHERE org_id=? AND order_date>=? AND order_date<? AND order_id>? AND order_id<=? ORDER BY order_id LIMIT ?",
                (org, lo, hi, after, p["max_id"], page_size),
            ).fetchall()
            out = {"last_id": after, "months": defaultdict(int), "products": defaultdict(int), "customers": defaultdict(int)}
            for order_id, date, product, customer, cents in rows:
                out["last_id"] = order_id
                out["months"][date[:7]] += cents
                out["products"][product] += cents
                out["customers"][customer] += cents
            return {k: (dict(v) if isinstance(v, defaultdict) else v) for k, v in out.items()}

        part = journal.step(f"read page {page} of {p['pages']}", read_page)
        partials.append(part)
        after = part["last_id"]

    summary = merge(year, partials)

    def save():  # idempotent: the same numbers again if the first try's answer was lost
        db.execute("UPDATE reports SET summary=?, status='awaiting_approval' WHERE org_id=? AND report_id=? AND status IN ('running','awaiting_approval')", (json.dumps(summary), org, report_id))
        return True

    journal.step("save report", save)

    try:
        event = journal.wait_for_event("wait for approval", "approval", on_wait)
    except Timeout:
        journal.step("mark expired", lambda: run_sql("UPDATE reports SET status='expired' WHERE org_id=? AND report_id=? AND status='awaiting_approval'", org, report_id))
        return "expired"

    def publish():
        # Authority at publish time: BOTH people, read now. The event only says who asked.
        approver = event["approved_by"]
        if not is_role(approver, "admin"):
            db.execute("UPDATE reports SET status='refused', reason='approver is no longer an admin' WHERE org_id=? AND report_id=? AND status='awaiting_approval'", (org, report_id))
        elif not is_role(starter, "admin", "member"):
            db.execute("UPDATE reports SET status='refused', reason='starter is no longer a member' WHERE org_id=? AND report_id=? AND status='awaiting_approval'", (org, report_id))
        else:
            db.execute("UPDATE reports SET status='published', approved_by=? WHERE org_id=? AND report_id=? AND status='awaiting_approval'", (approver, org, report_id))
        return db.execute("SELECT status FROM reports WHERE org_id=? AND report_id=?", (org, report_id)).fetchone()[0]

    return journal.step("publish", publish)
