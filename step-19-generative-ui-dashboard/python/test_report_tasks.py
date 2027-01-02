import pytest

from report_tasks import LONG_REPORT_MONTHS, NOT_FOUND, TASK_STATUS, Tasks, report_id_from_task_id, run_name

ID = "11111111-1111-4111-8111-111111111111"


def test_a_task_id_is_the_run_name_of_this_company_only():
    assert report_id_from_task_id("acme", run_name("acme", ID)) == ID
    assert report_id_from_task_id("acme", run_name("zed", ID)) is None
    assert report_id_from_task_id("acme", f"org_acme_report_{ID}_extra") is None
    assert report_id_from_task_id("acme", "nonsense") is None


def test_every_report_status_maps_to_a_task_status():
    assert TASK_STATUS["running"] == "working"
    assert TASK_STATUS["needs_confirmation"] == "input_required"
    assert TASK_STATUS["awaiting_approval"] == TASK_STATUS["published"] == "completed"
    assert {TASK_STATUS[s] for s in ("refused", "failed", "expired")} == {"failed"}


def test_another_company_gets_the_same_answer_as_an_id_that_does_not_exist():
    t = Tasks()
    task = t.start("acme", "ana")
    for bad in (task["taskId"], f"org_zed_report_{ID}", "nonsense"):
        for call in (lambda b=bad: t.get("zed", "zoe", b), lambda b=bad: t.update("zed", "zoe", b, {}), lambda b=bad: t.cancel("zed", "zoe", "admin", b)):
            with pytest.raises(LookupError, match=NOT_FOUND):
                call()
    assert task["taskId"] not in t.terminated


def test_only_the_starter_answers_and_the_answer_names_the_verified_user():
    t = Tasks()
    task = t.start("acme", "ana", months=18)
    t.reports[("acme", report_id_from_task_id("acme", task["taskId"]))].status = "needs_confirmation"
    with pytest.raises(LookupError):
        t.update("acme", "bob", task["taskId"], {"confirm": True})  # same company, not the starter
    t.update("acme", "ana", task["taskId"], {"confirm": True, "answered_by": "someone-else"})
    assert t.events[task["taskId"]] == [{"answered_by": "ana", "accept": True}]
    assert LONG_REPORT_MONTHS == 12


def test_cancel_terminates_once_and_leaves_finished_work_alone():
    t = Tasks()
    task = t.start("acme", "ana")
    t.cancel("acme", "ana", "member", task["taskId"])
    t.cancel("acme", "ana", "member", task["taskId"])  # twice is fine
    assert t.get("acme", "ana", task["taskId"])["status"] == "cancelled"
    done = t.start("acme", "ana")
    t.reports[("acme", report_id_from_task_id("acme", done["taskId"]))].status = "published"
    t.cancel("acme", "ana", "member", done["taskId"])
    assert done["taskId"] not in t.terminated
