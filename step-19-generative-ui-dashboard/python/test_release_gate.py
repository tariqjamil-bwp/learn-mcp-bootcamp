import pytest

from release_gate import gate, queue_kind, rollout_split, shared_state


def env(name, suffix, d1="d1-a", kv="kv-a", hd="hd-a"):
    q = f"step-18{suffix}"
    return {
        "name": name,
        "vars": {"BASE_URL": f"https://{name}.example.dev"},
        "d1_databases": [{"database_name": f"auth{suffix}", "database_id": d1}],
        "kv_namespaces": [{"id": kv}],
        "hyperdrive": [{"id": hd}],
        "workflows": [{"name": f"report{suffix}"}],
        "queues": {
            "producers": [{"queue": f"order-imports-{q}"}, {"queue": f"order-events-{q}"}],
            "consumers": [{"queue": f"order-imports-{q}", "dead_letter_queue": f"order-imports-{q}-dlq"}, {"queue": f"order-events-{q}-dlq"}],
        },
    }


def test_gate_allows_the_baseline_and_the_allowed_drop():
    assert gate(["pass"] * 30, 0.9)[0]
    assert gate(["pass"] * 27 + ["fail"] * 3, 0.9)[0]


def test_gate_blocks_a_fall_and_counts_errors_against():
    ok, rate, why = gate(["pass"] * 26 + ["fail"] * 4, 0.9)
    assert not ok and "BELOW" in why and rate == pytest.approx(26 / 30)
    assert not gate(["pass"] * 26 + ["error"] * 4, 0.9)[0]
    assert not gate([], 0.9)[0]


def test_queue_names_are_told_apart_by_shape_in_every_environment():
    assert queue_kind("order-events-step-18-staging") == ("events", False)
    assert queue_kind("order-events-step-18-staging-dlq") == ("events", True)
    assert queue_kind("order-imports-step-18-dlq") == ("imports", True)
    assert queue_kind("something-else")[0] == "unknown"


def test_separate_environments_share_nothing():
    assert shared_state(env("prod", "", "d1-p", "kv-p", "hd-p"), env("stg", "-staging", "d1-s", "kv-s", "hd-s")) == {}


def test_a_copied_line_is_caught():
    leaks = shared_state(env("prod", "", "d1-p", "kv-p", "hd-same"), env("stg", "-staging", "d1-s", "kv-s", "hd-same"))
    assert leaks == {"hyperdrive": {"hd-same"}}


def test_rollout_split():
    assert rollout_split("new", "old", 10) == ["new@10%", "old@90%"]
    assert rollout_split("new", "old", 100) == ["new@100%"]
    with pytest.raises(ValueError):
        rollout_split("new", "old", 0)
