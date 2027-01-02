"""Run: cd step-11-durable-objects/python && python -m pytest -q   (or: uv run pytest -q)"""
import asyncio

import pytest

from user_state import DRAFT_TTL_S, RATE_LIMIT, Registry, user_object_name


class Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


def run(coro):
    return asyncio.run(coro)


def test_two_companies_with_the_same_user_id_get_different_objects():
    assert user_object_name("acme", "u1") == "org:acme:user:u1"
    assert user_object_name("acme", "u1") != user_object_name("zed", "u1")
    with pytest.raises(ValueError):
        user_object_name("acme", "u1:org:zed")


def test_same_name_same_object_different_name_different_object():
    reg = Registry()
    a1, a2, z = reg.get("org:acme:user:u1"), reg.get("org:acme:user:u1"), reg.get("org:zed:user:u1")
    assert a1 is a2 and a1 is not z


def test_draft_builds_over_calls_and_merges_products():
    s = Registry().get("x")

    async def go():
        await s.add_to_draft("Rice", 2, "buyer@example.com")
        await s.add_to_draft("Tea", 1)
        await s.add_to_draft("RICE", 3)
        return await s.get_draft()

    d = run(go())
    assert d["customer_email"] == "buyer@example.com"
    assert d["lines"] == [{"product": "Rice", "quantity": 5}, {"product": "Tea", "quantity": 1}]


def test_rate_limit_blocks_the_21st_call_then_resets_after_a_minute():
    clock = Clock()
    s = Registry(clock).get("x")

    async def go():
        for _ in range(RATE_LIMIT):
            assert (await s.check_limit())["ok"]
        blocked = await s.check_limit()
        clock.now += 61
        return blocked, await s.check_limit()

    blocked, later = run(go())
    assert blocked["ok"] is False and blocked["retry_after_sec"] >= 1
    assert later["ok"] is True


def test_parallel_calls_cannot_both_slip_under_the_limit():
    s = Registry().get("x")

    async def go():
        return await asyncio.gather(*(s.check_limit() for _ in range(RATE_LIMIT + 5)))

    results = run(go())
    assert sum(r["ok"] for r in results) == RATE_LIMIT


def test_submit_clears_the_draft_only_after_success_and_locks_against_a_second_submit():
    s = Registry().get("x")

    async def go():
        await s.add_to_draft("Rice", 1, "buyer@example.com")
        first = await s.begin_submit()
        second = await s.begin_submit()  # while the first is "saving"
        await s.abort_submit(first["token"])  # pretend the database failed
        kept = await s.get_draft()
        retry = await s.begin_submit()
        await s.finish_submit(retry["token"])  # now it saved
        return first, second, kept, await s.get_draft()

    first, second, kept, after = run(go())
    assert first["ok"] and not second["ok"]
    assert len(kept["lines"]) == 1  # kept after the failure
    assert after["lines"] == []  # cleared after success


def test_alarm_clears_a_draft_left_for_24_hours():
    clock = Clock()
    s = Registry(clock).get("x")

    async def go():
        await s.add_to_draft("Rice", 1)
        clock.now += DRAFT_TTL_S + 1
        await s.alarm()
        return await s.get_draft()

    assert run(go())["lines"] == []
