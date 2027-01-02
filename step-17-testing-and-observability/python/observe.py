"""Python twin of src/observe.ts and evals/grade.ts (study copy, git-ignored, not deployed).

log_event  : one JSON line per thing that happened.
error_label: a safe label for an error, never its message.
matches / grade: the marker used by the evals.
"""
import json
import re


def log_event(event, **fields):
    line = json.dumps({"event": event, **{k: v for k, v in fields.items() if v is not None}})
    print(line)
    return line


def error_label(error):
    label = str(getattr(error, "code", None) or type(error).__name__)
    return label if re.fullmatch(r"[\w.-]{1,60}", label) else "unknown"


def matches(expected, actual):
    if expected is None:
        return actual is None
    if isinstance(expected, list):
        if not isinstance(actual, list) or len(actual) != len(expected):
            return False
        left = list(actual)
        for e in expected:
            hit = next((i for i, a in enumerate(left) if matches(e, a)), None)
            if hit is None:
                return False
            left.pop(hit)
        return True
    if isinstance(expected, dict):
        if "contains" in expected:
            return isinstance(actual, str) and expected["contains"].lower() in actual.lower()
        if "anyOf" in expected:
            return any(matches(e, actual) for e in expected["anyOf"])
        return isinstance(actual, dict) and all(matches(v, actual.get(k)) for k, v in expected.items())
    return type(expected) is type(actual) and expected == actual


def grade(case, calls, read_only_tools):
    """calls is a list of (tool name, arguments). Returns (passed, why)."""
    expected = [e["tool"] for e in case["expect"]]
    for name, _ in calls:
        if name not in read_only_tools and name not in expected:
            return False, f"called {name}, which changes data and was not asked for"
    if not expected:
        return (True, "no tool, as expected") if not calls else (False, "should not call a tool")
    for name, args in calls:
        if any(e["tool"] == name and matches(e["args"], args) for e in case["expect"]):
            return True, f"called {name}"
    return False, "right tool, wrong arguments" if any(n in expected for n, _ in calls) else "wrong tool"
