"""Step 11, Python study twin: the UserState Durable Object, as plain Python.

NOT deployed or submitted (the TypeScript src/user-state.ts is the deliverable). It shows the
same ideas with things you already know:

  Durable Object name  ->  a dict key
  one instance per name -> registry.setdefault(name, UserState())
  "one request at a time" -> asyncio.Lock per object
  object storage        -> a dict on the object
  alarm                 -> a stored "wake me at" time (a real server would use a timer)
"""
from __future__ import annotations

import asyncio
import re
import time
import uuid
from dataclasses import dataclass, field
from typing import Callable

RATE_LIMIT = 20            # write calls per user per window
WINDOW_S = 60
DRAFT_TTL_S = 24 * 60 * 60  # an untouched draft is cleared after 24 hours
SUBMIT_LOCK_S = 60
MAX_LINES = 20
MAX_QUANTITY = 1000

_SAFE = re.compile(r"^[A-Za-z0-9_-]+$")


def user_object_name(org_id: str, user_id: str) -> str:
    """org:<orgId>:user:<userId>. Both parts come from the verified token, never from tool input.

    Neither may contain ':', so two different (company, user) pairs can never give the same name.
    """
    if not _SAFE.match(org_id) or not _SAFE.match(user_id):
        raise ValueError("Invalid company or user id for a tenant name.")
    return f"org:{org_id}:user:{user_id}"


@dataclass
class _Draft:
    customer_email: str | None = None
    lines: list[dict] = field(default_factory=list)  # {"product": str, "quantity": int}
    touched_at: float = 0.0
    submit: dict | None = None  # {"token": str, "until": float}


class UserState:
    """One instance per signed-in person. Holds a draft order and a write-call counter."""

    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        self._clock = clock
        self._lock = asyncio.Lock()  # all calls for ONE person run one after another
        self._draft: _Draft | None = None
        self._window = {"start": 0.0, "count": 0}
        self.alarm_at: float | None = None

    # ---- rate limit -----------------------------------------------------------------------
    async def check_limit(self) -> dict:
        async with self._lock:
            now = self._clock()
            if self._window["count"] == 0 or now - self._window["start"] >= WINDOW_S:
                self._window = {"start": now, "count": 0}
            if self._window["count"] >= RATE_LIMIT:
                wait = max(1, int(self._window["start"] + WINDOW_S - now) + 1)
                return {"ok": False, "retry_after_sec": wait}
            self._window["count"] += 1
            return {"ok": True, "remaining": RATE_LIMIT - self._window["count"]}

    # ---- draft ----------------------------------------------------------------------------
    def _load(self, now: float) -> _Draft | None:
        if self._draft and now - self._draft.touched_at >= DRAFT_TTL_S:
            self._draft = None  # expired, even if the alarm has not run yet
        return self._draft

    @staticmethod
    def _view(d: _Draft | None) -> dict:
        return {"customer_email": d.customer_email if d else None, "lines": [dict(l) for l in d.lines] if d else []}

    async def get_draft(self) -> dict:
        async with self._lock:
            return self._view(self._load(self._clock()))

    async def add_to_draft(self, product: str, quantity: int, customer_email: str | None = None) -> dict:
        async with self._lock:
            now = self._clock()
            d = self._load(now) or _Draft(touched_at=now)
            if d.submit and d.submit["until"] > now:
                return {"ok": False, "problem": "The draft is being submitted right now."}
            line = next((l for l in d.lines if l["product"].lower() == product.lower()), None)
            if line:
                if line["quantity"] + quantity > MAX_QUANTITY:
                    return {"ok": False, "problem": f"Most per line is {MAX_QUANTITY}."}
                line["quantity"] += quantity
            else:
                if len(d.lines) >= MAX_LINES:
                    return {"ok": False, "problem": f"The draft already has {MAX_LINES} lines."}
                d.lines.append({"product": product, "quantity": quantity})
            if customer_email:
                d.customer_email = customer_email
            d.touched_at = now
            self._draft = d
            self.alarm_at = now + DRAFT_TTL_S  # replaces the old alarm
            return {"ok": True, "draft": self._view(d)}

    async def clear_draft(self) -> dict:
        async with self._lock:
            d = self._load(self._clock())
            if d and d.submit and d.submit["until"] > self._clock():
                return {"ok": False, "problem": "The draft is being submitted right now."}
            self._draft, self.alarm_at = None, None
            return {"ok": True}

    # ---- submit: lock first, delete only after the order is saved ---------------------------
    async def begin_submit(self) -> dict:
        async with self._lock:
            now = self._clock()
            d = self._load(now)
            if not d or not d.lines:
                return {"ok": False, "problem": "The draft is empty."}
            if not d.customer_email:
                return {"ok": False, "problem": "The draft has no customer yet."}
            if d.submit and d.submit["until"] > now:
                return {"ok": False, "problem": "The draft is already being submitted."}
            token = str(uuid.uuid4())
            d.submit = {"token": token, "until": now + SUBMIT_LOCK_S}
            return {"ok": True, "draft": self._view(d), "token": token}

    async def finish_submit(self, token: str) -> None:  # the order is saved: now delete the draft
        async with self._lock:
            if self._draft and self._draft.submit and self._draft.submit["token"] == token:
                self._draft, self.alarm_at = None, None

    async def abort_submit(self, token: str) -> None:  # saving failed: keep the draft, release the lock
        async with self._lock:
            if self._draft and self._draft.submit and self._draft.submit["token"] == token:
                self._draft.submit = None

    # ---- alarm ----------------------------------------------------------------------------
    async def alarm(self) -> None:
        async with self._lock:
            now = self._clock()
            if self._draft and now - self._draft.touched_at >= DRAFT_TTL_S:
                self._draft = None
            self.alarm_at = None


class Registry:
    """The 'namespace': same name always gives the same object."""

    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        self._clock = clock
        self._objects: dict[str, UserState] = {}

    def get(self, name: str) -> UserState:
        return self._objects.setdefault(name, UserState(self._clock))
