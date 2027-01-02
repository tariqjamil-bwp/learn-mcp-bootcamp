import json
from pathlib import Path

from observe import error_label, grade, log_event, matches

CASES = {c["id"]: c for c in json.loads((Path(__file__).parent.parent / "evals/tool-choice.json").read_text())["cases"]}
READS = {"list_orders", "get_sales_summary", "describe_schema"}


def test_log_line_is_json_and_skips_empty_fields():
    line = json.loads(log_event("tool_call", tool="list_orders", result="ok", error_type=None))
    assert line == {"event": "tool_call", "tool": "list_orders", "result": "ok"}


def test_error_label_never_copies_the_message():
    assert error_label(ValueError("buyer@example.com is bad")) == "ValueError"


def test_grade():
    chart = CASES["monthly-chart"]
    assert grade(chart, [("get_sales_summary", {"group_by": "month"})], READS)[0]
    assert grade(chart, [("get_sales_summary", {"group_by": "product"})], READS) == (False, "right tool, wrong arguments")
    assert not grade(chart, [("get_sales_summary", {"group_by": "month"}), ("clear_draft", {})], READS)[0]
    assert grade(CASES["no-tool-weather"], [], READS)[0]
    assert not grade(CASES["no-tool-weather"], [("list_orders", {})], READS)[0]


def test_an_extra_order_line_is_a_wrong_order():
    want = CASES["full-order"]["expect"][0]["args"]["items"]
    good = [{"product": "Tea 500g", "quantity": 4}, {"product": "Basmati Rice 5kg", "quantity": 10}]
    assert matches(want, good)
    assert not matches(want, [*good, {"product": "Sugar 1kg", "quantity": 1}])
