from sales_report import Journal, World, merge, run_report

ORDERS = [  # (org, id, date, product, customer, cents)
    ("acme", 1, "2026-01-10", "Widget", "Ana", 2000), ("acme", 2, "2026-01-20", "Widget", "Bob", 1000),
    ("acme", 3, "2026-02-05", "Gadget", "Ana", 500), ("acme", 4, "2026-03-15", "Widget", "Bob", 3000),
    ("acme", 5, "2025-12-31", "Widget", "Ana", 100000),  # last year: left out
    ("zed", 6, "2026-01-10", "Widget", "Zoe", 99900),  # another company: never counted
]


def setup():
    w = World()
    w.db.executemany("INSERT INTO orders VALUES (?,?,?,?,?,?)", ORDERS)
    w.db.execute("INSERT INTO reports VALUES ('acme','r1','running',NULL,NULL,NULL)")
    w.roles = {("acme", "ana"): "member", ("acme", "boss"): "admin"}
    j = Journal()
    j.events["approval"].append({"approved_by": "boss"})
    return w, j


def status(w):
    return w.db.execute("SELECT status FROM reports").fetchone()[0]


def test_published_with_the_right_numbers():
    w, j = setup()
    assert run_report(w, j, "acme", "ana", "r1", 2026, page_size=2) == "published"
    summary = j.saved["plan"], j.saved["read page 1 of 2"]
    assert summary[0]["pages"] == 2
    revenue = w.db.execute("SELECT summary FROM reports").fetchone()[0]
    assert '"revenue": 65.0' in revenue and "Zoe" not in revenue


def test_replay_runs_no_step_twice():
    w, j = setup()
    run_report(w, j, "acme", "ana", "r1", 2026)
    ran = list(j.ran)
    assert run_report(w, j, "acme", "ana", "r1", 2026) == "published"  # "after a crash"
    assert j.ran == ran


def test_failing_step_is_retried():
    w, j = setup()
    calls = {"n": 0}
    original = j.step

    def flaky(name, fn, retries=4):
        def wrapped():
            if name.startswith("read page 1") and calls["n"] < 2:
                calls["n"] += 1
                raise RuntimeError("Neon is down")
            return fn()

        return original(name, wrapped, retries)

    j.step = flaky
    assert run_report(w, j, "acme", "ana", "r1", 2026) == "published"
    assert calls["n"] == 2


def test_demoted_approver_means_not_published():
    w, j = setup()
    assert run_report(w, j, "acme", "ana", "r1", 2026, on_wait=lambda: w.roles.update({("acme", "boss"): "member"})) == "refused"
    assert status(w) == "refused"


def test_no_approval_means_expired():
    w, j = setup()
    j.events["approval"].clear()
    assert run_report(w, j, "acme", "ana", "r1", 2026) == "expired"


def test_merge_is_order_independent():
    a = {"months": {"2026-01": 150}, "products": {"A": 5}, "customers": {}}
    b = {"months": {"2026-01": 50}, "products": {"A": 5, "B": 1}, "customers": {}}
    assert merge(2026, [a, b]) == merge(2026, [b, a])
    assert merge(2026, [a, b])["by_month"]["2026-01"] == 2.0
