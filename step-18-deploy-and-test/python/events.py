"""Step 15 Python twin: the ideas of src/events.ts and src/webhook.ts in plain Python.

Not deployed and not submitted (the TypeScript src/ is the deliverable). It shows, with a list standing in for
the Neon `events` table, how the five ideas work:

1. an event is written with the order (outbox), with a unique dedupe key
2. a monthly target fires only when an order *crosses* it
3. a cursor is just "the last sequence number you saw", so polling never repeats or skips
4. a webhook body is signed with HMAC-SHA256 (Standard Webhooks)
5. a receiver that gets a message twice can drop the copy by its id
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import time
from dataclasses import dataclass, field


@dataclass
class EventStore:
    """One company's events (the Neon `events` table filtered by org_id)."""

    rows: list[dict] = field(default_factory=list)
    _dedupe: set[str] = field(default_factory=set)

    def add(self, event_id: str, name: str, data: dict, dedupe_key: str) -> bool:
        # UNIQUE (org_id, dedupe_key) + ON CONFLICT DO NOTHING
        if dedupe_key in self._dedupe:
            return False
        self._dedupe.add(dedupe_key)
        self.rows.append({"seq": len(self.rows) + 1, "event_id": event_id, "name": name, "data": data})
        return True

    def poll(self, name: str, cursor: int | None, max_events: int = 50) -> dict:
        """events/poll: cursor None means 'from now'."""
        latest = self.rows[-1]["seq"] if self.rows else 0
        if cursor is None:
            return {"events": [], "cursor": latest, "has_more": False}
        newer = [r for r in self.rows if r["seq"] > cursor and r["name"] == name]
        page = newer[:max_events]
        return {"events": page, "cursor": page[-1]["seq"] if page else max(cursor, latest), "has_more": len(newer) > max_events}


def record_order(store: EventStore, order: dict, month_total_after: float, threshold: float) -> None:
    """What recordOrderEvents does inside the order's transaction."""
    store.add(f"evt_order_{order['id']}", "order.created",
              {"orderId": order["id"], "total": order["total"], "customer": order["customer"]}, f"order:{order['id']}")
    if threshold <= 0:
        return  # 0 means "no target"
    before = round(month_total_after - order["total"], 2)
    month = order["date"][:7]
    # crossed = below the target before THIS order, at or above it now
    if before < threshold <= month_total_after:
        store.add(f"evt_thr_{month}_{threshold}", "sales.threshold_reached",
                  {"month": month, "total": month_total_after, "threshold": threshold}, f"thr:{month}:{threshold}")


def sign(secret: str, msg_id: str, timestamp: int, body: str) -> str:
    """Standard Webhooks signature: v1,base64(HMAC-SHA256(secret, '<id>.<timestamp>.<body>'))."""
    key = base64.b64decode(secret.removeprefix("whsec_"))
    mac = hmac.new(key, f"{msg_id}.{timestamp}.{body}".encode(), hashlib.sha256).digest()
    return "v1," + base64.b64encode(mac).decode()


def verify(secret: str, msg_id: str, timestamp: int, body: str, signature: str, now: float | None = None) -> bool:
    """What the RECEIVER does: reject old timestamps (5 minutes) and compare in constant time."""
    if abs((now if now is not None else time.time()) - timestamp) > 300:
        return False
    return hmac.compare_digest(sign(secret, msg_id, timestamp, body), signature)


class Receiver:
    """Drops a message it has already handled, by webhook-id."""

    def __init__(self) -> None:
        self.seen: set[str] = set()
        self.handled: list[str] = []

    def handle(self, msg_id: str, body: str) -> bool:
        if msg_id in self.seen:
            return False
        self.seen.add(msg_id)
        self.handled.append(body)
        return True
