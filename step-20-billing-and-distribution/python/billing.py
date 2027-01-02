"""Step 20 in Python: the same billing rules as src/billing.ts, src/stripe.ts and src/billing-store.ts.

A study twin (git-ignored, never deployed). Read it next to the TypeScript:
  - PLANS / tool_cost / is_large_share      the catalogue and what a call costs
  - verify_stripe_signature                 HMAC-SHA256 over "<timestamp>.<raw body>", constant-time compare
  - UsageCounter                            one counter per company; an asyncio.Lock stands in for the Durable Object
  - apply_event                             dedupe by event id + "newer wins", in ONE sqlite transaction (D1 is SQLite)
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import sqlite3
import time
from dataclasses import dataclass

PLANS = {
    "free": {"price_cents": 0, "monthly_uses": 100, "features": ()},
    "pro": {"price_cents": 2900, "monthly_uses": 500, "features": ("imports", "reports")},
    "team": {"price_cents": 9900, "monthly_uses": 5000, "features": ("imports", "reports")},
}
FREE_OF_CHARGE = {"get_my_plan", "upgrade_plan", "list_my_companies"}
FEATURE_OF = {"bulk_import_orders": "imports", "start_sales_report": "reports", "generate_sales_report": "reports", "approve_report": "reports"}
LARGE_SHARE_PERCENT = 10


def tool_cost(tool: str, months: int | None = None) -> int:
    if tool in FREE_OF_CHARGE:
        return 0
    if tool == "bulk_import_orders":
        return 5
    if tool in ("start_sales_report", "generate_sales_report"):
        m = 12 if months is None else min(36, max(1, months))
        return 10 + 5 * m
    return 1


def is_large_share(plan: str, cost: int) -> bool:
    return cost > 1 and cost * 100 >= PLANS[plan]["monthly_uses"] * LARGE_SHARE_PERCENT


def usage_period(now: float | None = None) -> str:
    return time.strftime("%Y-%m", time.gmtime(now))


# ---- Stripe's signature -------------------------------------------------------------------------------------------
def sign_payload(secret: str, timestamp: int, payload: str) -> str:
    return hmac.new(secret.encode(), f"{timestamp}.{payload}".encode(), hashlib.sha256).hexdigest()


def verify_stripe_signature(payload: str, header: str | None, secret: str, now: int | None = None, tolerance: int = 300) -> bool:
    if not header or not secret:
        return False
    timestamp, candidates = None, []
    for part in header.split(","):
        key, _, value = part.partition("=")
        if key.strip() == "t" and value.strip().isdigit():
            timestamp = int(value)
        elif key.strip() == "v1" and value.strip():
            candidates.append(value.strip())
    if timestamp is None or not candidates:
        return False
    if abs((now if now is not None else int(time.time())) - timestamp) > tolerance:
        return False  # too old (replay) or from the future
    expected = sign_payload(secret, timestamp, payload)
    return any(hmac.compare_digest(c, expected) for c in candidates)  # compare_digest: constant time


# ---- the usage counter ------------------------------------------------------------------------------------------
@dataclass
class Charge:
    ok: bool
    used: int
    limit: int


class UsageCounter:
    """One per company. The lock plays the part of the Durable Object: calls for one company run one at a time,
    so two parallel calls can never both read an old count."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._period, self._used = "", 0

    async def charge(self, period: str, units: int, limit: int) -> Charge:
        async with self._lock:
            if self._period != period:  # a new month starts at zero
                self._period, self._used = period, 0
            if self._used + units > limit:
                return Charge(False, self._used, limit)
            self._used += units
            return Charge(True, self._used, limit)

    async def refund(self, period: str, units: int) -> None:
        async with self._lock:
            if self._period == period:
                self._used = max(0, self._used - units)


# ---- applying a Stripe event: once, and newest wins ------------------------------------------------------------------
SCHEMA = """
CREATE TABLE company_billing (org_id TEXT PRIMARY KEY, plan TEXT NOT NULL DEFAULT 'free', status TEXT NOT NULL DEFAULT 'active',
  stripe_subscription_id TEXT, last_event_created INTEGER NOT NULL DEFAULT 0);
CREATE TABLE billing_checkouts (session_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, plan TEXT NOT NULL);
CREATE TABLE billing_events (event_id TEXT PRIMARY KEY, org_id TEXT, type TEXT NOT NULL, created INTEGER NOT NULL);
"""
NOT_SEEN = "NOT EXISTS (SELECT 1 FROM billing_events WHERE event_id = ?)"


def apply_checkout_completed(db: sqlite3.Connection, event_id: str, created: int, session_id: str, subscription: str) -> str:
    """The company comes from OUR billing_checkouts row for this session, never from anything in the event."""
    row = db.execute("SELECT org_id, plan FROM billing_checkouts WHERE session_id = ?", (session_id,)).fetchone()
    if row is None:
        db.execute("INSERT OR IGNORE INTO billing_events VALUES (?, NULL, 'checkout.session.completed', ?)", (event_id, created))
        db.commit()
        return "ignored"
    org, plan = row
    with db:  # one transaction: both statements or neither
        changed = db.execute(
            f"""INSERT INTO company_billing (org_id, plan, status, stripe_subscription_id, last_event_created)
                SELECT ?, ?, 'active', ?, ? WHERE {NOT_SEEN}
                ON CONFLICT(org_id) DO UPDATE SET plan = excluded.plan, status = 'active',
                  stripe_subscription_id = excluded.stripe_subscription_id, last_event_created = excluded.last_event_created
                WHERE company_billing.last_event_created <= excluded.last_event_created""",
            (org, plan, subscription, created, event_id),
        ).rowcount
        recorded = db.execute("INSERT OR IGNORE INTO billing_events VALUES (?, ?, 'checkout.session.completed', ?)", (event_id, org, created)).rowcount
    if changed:
        return "applied"
    return "duplicate" if recorded == 0 else "stale"


def apply_subscription_deleted(db: sqlite3.Connection, event_id: str, created: int, subscription: str) -> str:
    row = db.execute("SELECT org_id FROM company_billing WHERE stripe_subscription_id = ?", (subscription,)).fetchone()
    if row is None:
        return "ignored"
    with db:
        changed = db.execute(
            f"""UPDATE company_billing SET plan = 'free', status = 'canceled', last_event_created = ?
                WHERE org_id = ? AND stripe_subscription_id = ? AND last_event_created <= ? AND {NOT_SEEN}""",
            (created, row[0], subscription, created, event_id),
        ).rowcount
        recorded = db.execute("INSERT OR IGNORE INTO billing_events VALUES (?, ?, 'customer.subscription.deleted', ?)", (event_id, row[0], created)).rowcount
    if changed:
        return "applied"
    return "duplicate" if recorded == 0 else "stale"


def new_db() -> sqlite3.Connection:
    db = sqlite3.connect(":memory:")
    db.executescript(SCHEMA)
    return db
