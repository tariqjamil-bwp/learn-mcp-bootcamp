"""Python twin of src/tasks.ts (step 14). Study code, not deployed.

An MCP task is a handle (task id) for work that outlives a request. Three ideas, all here in plain Python:

1. THE HANDLE IS THE WORKFLOW RUN'S NAME. `task_id = org_<company>_report_<uuid>`. No task table: the state is read
   from the same report row the step 13 tools read. In Python terms: `get_task` is a pure function of the row.
2. OWNERSHIP IS EXACT MATCH. A task id is accepted only if it equals the name THIS company would build for that
   report, and the report is then looked up among THIS company's rows. Another company's id, a forged id and an id
   that never existed all get the same answer: "not found". (A Python dict keyed by (org, report) does the same.)
3. LIFECYCLE IS A MAPPING. working / input_required / completed / failed / cancelled come from the row's status.

Everything is in memory (dict instead of Neon, a list of calls instead of the Workflow binding).
"""
from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field

NOT_FOUND = "No task with that id in your company. Check the id."
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
LONG_REPORT_MONTHS = 12  # more months than this needs the person's yes

# report status (our database word) -> task status (the MCP word)
TASK_STATUS = {
    "running": "working",
    "needs_confirmation": "input_required",
    "awaiting_approval": "completed",  # the numbers are saved; publishing is a separate admin step
    "published": "completed",
    "refused": "failed",
    "failed": "failed",
    "expired": "failed",
    "cancelled": "cancelled",
}
OPEN = ("running", "needs_confirmation")  # the only states a cancel can still change


def run_name(org: str, report_id: str) -> str:
    if not UUID.match(report_id):
        raise ValueError("Invalid report id for a tenant name.")
    return f"org_{org}_report_{report_id}"


def report_id_from_task_id(org: str, task_id: str) -> str | None:
    """The report id inside a task id, or None. Accepted only if it is EXACTLY this company's run name."""
    at = task_id.rfind("_report_")
    if at < 0:
        return None
    report_id = task_id[at + len("_report_"):]
    return report_id if UUID.match(report_id) and run_name(org, report_id) == task_id else None


@dataclass
class Report:
    org: str
    report_id: str
    started_by: str
    status: str = "running"
    months: int = 12
    orders_total: int = 0
    reason: str | None = None


@dataclass
class Tasks:
    """The company's reports plus the Workflow runs (a dict of {run name: list of events, or 'terminated'})."""

    reports: dict[tuple[str, str], Report] = field(default_factory=dict)
    events: dict[str, list[dict]] = field(default_factory=dict)
    terminated: set[str] = field(default_factory=set)

    def start(self, org: str, user: str, months: int = 12) -> dict:
        report_id = str(uuid.uuid4())
        self.reports[(org, report_id)] = Report(org, report_id, user, months=months)
        name = run_name(org, report_id)
        self.events[name] = []
        return self.get(org, user, name)

    def _find(self, org: str, task_id: str) -> Report | None:
        report_id = report_id_from_task_id(org, task_id)
        # The lookup key includes the CALLER's company, so another company's report is simply not there.
        return self.reports.get((org, report_id)) if report_id else None

    def get(self, org: str, user: str, task_id: str) -> dict:
        r = self._find(org, task_id)
        if r is None:
            raise LookupError(NOT_FOUND)
        task = {"taskId": task_id, "status": TASK_STATUS[r.status]}
        if r.status == "needs_confirmation":
            task["inputRequests"] = {"confirm_size": f"{r.months} months, {r.orders_total} orders. Run it?"}
        if r.status in ("refused", "failed", "expired"):
            task["error"] = r.reason
        return task

    def update(self, org: str, user: str, task_id: str, answer: dict) -> None:
        """The answer to the size question. Only the person who started the report may give it."""
        r = self._find(org, task_id)
        if r is None or r.started_by != user:
            raise LookupError(NOT_FOUND)  # same words for "not yours" and "not there"
        if r.status != "needs_confirmation":
            return  # nothing is asked: ignore, like the spec says
        # answered_by comes from the verified user, never from the request body
        self.events[task_id].append({"answered_by": user, "accept": answer.get("confirm") is True})

    def cancel(self, org: str, user: str, role: str, task_id: str) -> None:
        r = self._find(org, task_id)
        if r is None or (r.started_by != user and role != "admin"):
            raise LookupError(NOT_FOUND)
        if r.status not in OPEN:
            return  # finished means finished; cancelling twice is fine
        self.terminated.add(task_id)  # terminate the run FIRST, then record it
        r.status, r.reason = "cancelled", "This report was cancelled."
