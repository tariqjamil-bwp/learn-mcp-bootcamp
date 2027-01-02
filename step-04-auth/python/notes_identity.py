"""Step 04, Python study twin: notes scoped to company + user, and the identity check
(src/notes.ts and src/identity.ts), as plain Python.

NOT deployed or submitted (the TypeScript is the deliverable). The ideas:

  key = org:<orgId>:user:<userId>:note:<reverse>:<id> -> you can only ever list YOUR prefix
  SAFE_ID check      -> an id with ':' or '*' could point into someone else's keys, so refuse it
  AsyncLocalStorage  -> contextvars.ContextVar (one identity per request)
  role from D1       -> a members dict, looked up on EVERY request (removal works at once)
"""
from __future__ import annotations

import json
import re
import uuid
from contextvars import ContextVar
from dataclasses import asdict, dataclass
from datetime import datetime, timezone

MAX_TIME = 9_999_999_999_999
SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
ORG_CLAIM = "https://stockroom/org"


class NoteNotFoundError(Exception):
    pass


class InvalidIdError(Exception):
    pass


@dataclass(frozen=True)
class Scope:
    org_id: str
    user_id: str


class FakeKV:
    """Just enough of Workers KV: put/get/delete and list(prefix, cursor) in pages."""

    def __init__(self, page_size: int = 1000) -> None:
        self._values: dict[str, str] = {}
        self._meta: dict[str, dict | None] = {}
        self.page_size = page_size

    def put(self, key: str, value: str, metadata: dict | None = None) -> None:
        self._values[key] = value
        self._meta[key] = metadata

    def get(self, key: str) -> str | None:
        return self._values.get(key)

    def delete(self, key: str) -> None:
        self._values.pop(key, None)
        self._meta.pop(key, None)

    def list(self, prefix: str, cursor: str | None = None) -> dict:
        names = sorted(k for k in self._values if k.startswith(prefix))
        start = int(cursor) if cursor else 0
        page = names[start : start + self.page_size]
        done = start + self.page_size >= len(names)
        return {
            "keys": [{"name": n, "metadata": self._meta[n]} for n in page],
            "list_complete": done,
            "cursor": None if done else str(start + self.page_size),
        }


@dataclass
class Note:
    id: str
    customer: str
    text: str
    created_at: str
    follow_up_on: str | None = None


def _assert_safe(value: str, what: str) -> None:
    if not SAFE_ID.match(value):
        raise InvalidIdError(f"Invalid {what}.")


def prefix_for(scope: Scope) -> str:
    _assert_safe(scope.org_id, "company id")
    _assert_safe(scope.user_id, "user id")
    return f"org:{scope.org_id}:user:{scope.user_id}:note:"


def key_for(scope: Scope, note_id: str, created_at: str) -> str:
    ms = int(datetime.fromisoformat(created_at).timestamp() * 1000)
    return f"{prefix_for(scope)}{str(MAX_TIME - ms).zfill(13)}:{note_id}"


def _summary(note: Note) -> dict:
    first = note.text.split("\n")[0]
    return {"id": note.id, "customer": note.customer,
            "preview": first if len(first) <= 80 else first[:77] + "...",
            "created_at": note.created_at}


def _find_key(kv: FakeKV, scope: Scope, note_id: str) -> str | None:
    _assert_safe(note_id, "note id")
    cursor = None
    while True:
        page = kv.list(prefix_for(scope), cursor)  # ONLY this caller's keys are scanned
        for k in page["keys"]:
            if k["name"].endswith(f":{note_id}"):
                return k["name"]
        if page["list_complete"]:
            return None
        cursor = page["cursor"]


def create_note(kv: FakeKV, scope: Scope, customer: str, text: str, now: datetime | None = None) -> Note:
    created = (now or datetime.now(timezone.utc)).isoformat()
    note = Note(str(uuid.uuid4()), customer, text, created)
    kv.put(key_for(scope, note.id, created), json.dumps(asdict(note)), metadata=_summary(note))
    return note


def get_note(kv: FakeKV, scope: Scope, note_id: str) -> Note | None:
    key = _find_key(kv, scope, note_id)
    raw = kv.get(key) if key else None
    return Note(**json.loads(raw)) if raw else None


def list_notes(kv: FakeKV, scope: Scope, limit: int, customer: str | None = None) -> dict:
    needle = customer.lower() if customer else None
    out: list[dict] = []
    cursor = None
    while True:
        page = kv.list(prefix_for(scope), cursor)
        for k in page["keys"]:
            m = k["metadata"]
            if m and (not needle or needle in m["customer"].lower()):
                out.append(m)
        if page["list_complete"]:
            break
        cursor = page["cursor"]
    return {"notes": out[:limit], "total": len(out)}


def delete_note(kv: FakeKV, scope: Scope, note_id: str) -> None:
    key = _find_key(kv, scope, note_id)
    if not key:
        raise NoteNotFoundError(note_id)
    kv.delete(key)


# ---- identity (identity.ts) ----------------------------------------------------------------
@dataclass(frozen=True)
class Identity:
    user_id: str
    org_id: str
    role: str  # "admin" | "member"


_current: ContextVar[Identity] = ContextVar("identity")


def current_identity() -> Identity:
    try:
        return _current.get()
    except LookupError:
        raise RuntimeError("No signed-in identity for this request.") from None


def run_as(identity: Identity, fn):
    token = _current.set(identity)
    try:
        return fn()
    finally:
        _current.reset(token)


def lookup_role(members: dict[tuple[str, str], str], user_id: str, org_id: str) -> str | None:
    """members maps (user_id, org_id) -> stored role string such as "admin,member"."""
    raw = members.get((user_id, org_id))
    if raw is None:
        return None
    roles = [r.strip() for r in raw.split(",")]
    return "admin" if "admin" in roles or "owner" in roles else "member"


def resolve_identity(members: dict, claims: dict) -> tuple[Identity | None, int]:
    """Returns (identity, 200) or (None, 403). The ROLE is never taken from the token."""
    user_id, org_id = claims.get("sub"), claims.get(ORG_CLAIM)
    if not isinstance(user_id, str) or not isinstance(org_id, str):
        return None, 403
    role = lookup_role(members, user_id, org_id)
    return (Identity(user_id, org_id, role), 200) if role else (None, 403)
