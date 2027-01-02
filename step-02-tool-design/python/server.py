"""Step 02 in Python: the notes tools from ../src/index.ts, for side-by-side study.

KV doesn't exist outside Cloudflare, so NoteStore keeps notes in a JSON file
(notes.json). It plays the role of the NOTES KV binding: the tools never keep
notes in Python memory between requests.
"""

import json
import uuid
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Annotated

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import BaseModel, Field

server = MCPServer("learn-mcp-step-02-python", version="1.0.0")


class Note(BaseModel):  # TS: NoteSchema in src/notes.ts
    id: str
    customer: str
    text: str
    followUpOn: str | None = None
    createdAt: str


class NoteSummary(BaseModel):
    id: str
    customer: str
    preview: str
    followUpOn: str | None = None
    createdAt: str


class NoteList(BaseModel):
    notes: list[NoteSummary]
    total: int


class Deleted(BaseModel):
    deleted: bool
    id: str


class NoteStore:
    """A tiny file-backed store standing in for Workers KV."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def _load(self) -> dict[str, dict]:
        return json.loads(self.path.read_text()) if self.path.exists() else {}

    def _save(self, data: dict[str, dict]) -> None:
        self.path.write_text(json.dumps(data, indent=2))

    def create(self, customer: str, text: str, follow_up_on: str | None) -> Note:
        note = Note(
            id=str(uuid.uuid4()),
            customer=customer,
            text=text,
            followUpOn=follow_up_on,
            createdAt=datetime.now(UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
        )
        data = self._load()
        data[note.id] = note.model_dump()
        self._save(data)
        return note

    def get(self, note_id: str) -> Note | None:
        raw = self._load().get(note_id)
        return Note(**raw) if raw else None

    def list(self, customer: str | None, limit: int) -> NoteList:
        notes = sorted(
            (Note(**n) for n in self._load().values()),
            key=lambda n: n.createdAt,
            reverse=True,
        )
        if customer:
            notes = [n for n in notes if customer.lower() in n.customer.lower()]
        summaries = [summarize(n) for n in notes]
        return NoteList(notes=summaries[:limit], total=len(summaries))

    def delete(self, note_id: str) -> bool:
        data = self._load()
        if data.pop(note_id, None) is None:
            return False
        self._save(data)
        return True


def summarize(note: Note) -> NoteSummary:
    first = note.text.split("\n")[0]
    preview = first if len(first) <= 80 else first[:77] + "..."
    return NoteSummary(
        id=note.id,
        customer=note.customer,
        preview=preview,
        followUpOn=note.followUpOn,
        createdAt=note.createdAt,
    )


STORE = NoteStore(Path(__file__).with_name("notes.json"))

READ_ONLY = ToolAnnotations(
    readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False
)
NoteId = Annotated[
    uuid.UUID,
    Field(description="The note's id, as returned by list_notes or create_note."),
]
Customer = Annotated[
    str,
    Field(
        min_length=1,
        max_length=120,
        description="The customer (company) the note is about, for example 'Karachi Foods'.",
    ),
]


@server.tool(
    title="List account notes",
    description=(
        "List saved account notes, newest first, as short summaries (id, customer, first line, dates). "
        "Use this to browse notes, to find notes about one customer, or to find a note's id before "
        "get_note or delete_note. Does not return full note text: call get_note for that."
    ),
    annotations=READ_ONLY,
)
def list_notes(
    customer: Annotated[
        str | None,
        Field(
            min_length=1,
            max_length=120,
            description="Only notes whose customer contains this text.",
        ),
    ] = None,
    limit: Annotated[
        int, Field(ge=1, le=50, description="How many notes to return, 1 to 50.")
    ] = 20,
) -> NoteList:
    return STORE.list(customer, limit)


@server.tool(
    title="Get one note",
    description="Get the full text of one account note by its id. Use after list_notes when the user wants to read a specific note.",
    annotations=READ_ONLY,
)
def get_note(id: NoteId) -> Note:
    note = STORE.get(str(id))
    if note is None:
        raise ToolError(
            f"No note has id {id}. Call list_notes to see the notes that exist and their ids."
        )
    return note


@server.tool(
    title="Create an account note",
    description=(
        "Save a new note about a customer, for example a call summary or a promise to send a price list. "
        "Use when the user asks to note, log or remember something about a customer. Returns the new note with its id."
    ),
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=False,
        openWorldHint=False,
    ),
)
def create_note(
    customer: Customer,
    text: Annotated[
        str,
        Field(
            min_length=1,
            max_length=2000,
            description="The note itself, in plain words.",
        ),
    ],
    followUpOn: Annotated[
        date | None, Field(description="Optional follow-up date, YYYY-MM-DD.")
    ] = None,
) -> Note:
    return STORE.create(
        customer.strip(), text.strip(), followUpOn.isoformat() if followUpOn else None
    )


@server.tool(
    title="Delete a note",
    description=(
        "Permanently delete one account note by its id. Only use when the user clearly asks to delete or remove a note. "
        "If you're not sure which note they mean, call list_notes first and confirm with the user."
    ),
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=True,
        idempotentHint=True,
        openWorldHint=False,
    ),
)
def delete_note(id: NoteId) -> Deleted:
    if not STORE.delete(str(id)):
        raise ToolError(
            f"No note has id {id}, so nothing was deleted. Call list_notes to check the id."
        )
    return Deleted(deleted=True, id=str(id))


def create_app():
    return server.streamable_http_app(
        streamable_http_path="/mcp", stateless_http=True, json_response=True
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(create_app(), host="127.0.0.1", port=8788)
