"""Step 03, Python study twin: notes storage on a KV store (src/notes.ts), as plain Python.

NOT deployed or submitted (the TypeScript is the deliverable). It shows the same ideas:

  Workers KV            -> FakeKV below (a dict; list() pages by key prefix, sorted by key)
  key = note:<reverse>:<id> -> newer notes sort FIRST because the time is subtracted from a big number
  key metadata          -> a small summary, so listing never reads every note
  Zod schema            -> a dataclass (use pydantic if you want runtime validation)
"""
from __future__ import annotations

import json
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timezone

PREFIX = "note:"
MAX_TIME = 9_999_999_999_999  # KV lists keys in lexicographic order; reversing the time puts new first


class NoteNotFoundError(Exception):
    pass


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


def _parse_time(iso: str) -> int:
    return int(datetime.fromisoformat(iso).timestamp() * 1000)


def key_for(note_id: str, created_at: str) -> str:
    reverse = str(MAX_TIME - _parse_time(created_at)).zfill(13)
    return f"{PREFIX}{reverse}:{note_id}"


def summarize(note: Note) -> dict:
    first_line = note.text.split("\n")[0]
    preview = first_line if len(first_line) <= 80 else first_line[:77] + "..."
    return {"id": note.id, "customer": note.customer, "preview": preview,
            "follow_up_on": note.follow_up_on, "created_at": note.created_at}


def _find_key(kv: FakeKV, note_id: str) -> str | None:
    cursor = None
    while True:
        page = kv.list(PREFIX, cursor)
        for k in page["keys"]:
            if k["name"].endswith(f":{note_id}"):
                return k["name"]
        if page["list_complete"]:
            return None
        cursor = page["cursor"]


def create_note(kv: FakeKV, customer: str, text: str, follow_up_on: str | None = None,
                now: datetime | None = None) -> Note:
    created = (now or datetime.now(timezone.utc)).isoformat()
    note = Note(str(uuid.uuid4()), customer, text, created, follow_up_on)
    kv.put(key_for(note.id, created), json.dumps(asdict(note)), metadata=summarize(note))
    return note


def get_note(kv: FakeKV, note_id: str) -> Note | None:
    key = _find_key(kv, note_id)
    raw = kv.get(key) if key else None
    return Note(**json.loads(raw)) if raw else None


def list_notes(kv: FakeKV, limit: int, customer: str | None = None) -> dict:
    needle = customer.lower() if customer else None
    matches: list[dict] = []
    cursor = None
    while True:
        page = kv.list(PREFIX, cursor)
        for k in page["keys"]:
            meta = k["metadata"]
            if not meta:
                continue
            if needle and needle not in meta["customer"].lower():
                continue
            matches.append(meta)
        if page["list_complete"]:
            break
        cursor = page["cursor"]
    return {"notes": matches[:limit], "total": len(matches)}


def delete_note(kv: FakeKV, note_id: str) -> None:
    key = _find_key(kv, note_id)
    if not key:
        raise NoteNotFoundError(note_id)
    kv.delete(key)
