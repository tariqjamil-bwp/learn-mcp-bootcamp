"""Run: cd step-20-billing-and-distribution/python && uv run --with pytest --with pytest-asyncio pytest -q"""
import asyncio

import pytest

from billing import (PLANS, UsageCounter, apply_checkout_completed, apply_subscription_deleted, is_large_share, new_db,
                     sign_payload, tool_cost, verify_stripe_signature)

NOW = 1_800_000_000


def test_costs_and_large_share():
    assert tool_cost("list_orders") == 1 and tool_cost("get_my_plan") == 0
    assert tool_cost("start_sales_report") == 70 and tool_cost("generate_sales_report", months=99) == 190
    assert is_large_share("pro", 70) and not is_large_share("team", 70) and not is_large_share("free", 1)
    assert PLANS["free"]["features"] == ()


def test_signature_known_value_and_attacks():
    # The same value the TypeScript test checks (computed independently).
    assert sign_payload("whsec_test", 1700000000, '{"a":1}') == "38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789"
    body = '{"id":"evt_1"}'
    good = sign_payload("s", NOW, body)
    assert verify_stripe_signature(body, f"t={NOW},v1={good}", "s", NOW)
    assert not verify_stripe_signature(body + " ", f"t={NOW},v1={good}", "s", NOW)  # changed body
    assert not verify_stripe_signature(body, f"t={NOW},v1={good}", "other", NOW)  # wrong secret
    assert not verify_stripe_signature(body, f"t={NOW - 301},v1={sign_payload('s', NOW - 301, body)}", "s", NOW)  # replay
    assert not verify_stripe_signature(body, f"t={NOW},v1={sign_payload('s', NOW - 5, body)}", "s", NOW)  # moved timestamp
    assert not verify_stripe_signature(body, None, "s", NOW) and not verify_stripe_signature(body, "junk", "s", NOW)


def test_twenty_calls_at_once_cannot_pass_the_limit():
    async def go():
        counter = UsageCounter()
        await counter.charge("2026-12", 90, 100)
        results = await asyncio.gather(*[counter.charge("2026-12", 1, 100) for _ in range(20)])
        return [r.ok for r in results], (await counter.charge("2026-12", 1, 100)).used
    oks, used = asyncio.run(go())
    assert oks.count(True) == 10 and oks.count(False) == 10 and used == 100


def test_new_month_resets_and_refund_never_goes_below_zero():
    async def go():
        c = UsageCounter()
        await c.charge("2026-11", 100, 100)
        assert (await c.charge("2026-12", 1, 100)).ok  # new month
        await c.refund("2026-12", 999)
        return (await c.charge("2026-12", 100, 100)).ok
    assert asyncio.run(go())


def _db_with_checkouts():
    db = new_db()
    db.executemany("INSERT INTO billing_checkouts VALUES (?,?,?)", [("cs_A", "A", "pro"), ("cs_B", "B", "pro")])
    db.commit()
    return db


def plan(db, org):
    row = db.execute("SELECT plan FROM company_billing WHERE org_id = ?", (org,)).fetchone()
    return row[0] if row else "free"


def test_session_for_A_never_changes_B_and_a_duplicate_applies_once():
    db = _db_with_checkouts()
    assert apply_checkout_completed(db, "evt_1", 100, "cs_A", "sub_A") == "applied"
    assert plan(db, "A") == "pro" and plan(db, "B") == "free"
    assert apply_checkout_completed(db, "evt_1", 100, "cs_A", "sub_A") == "duplicate"
    assert apply_checkout_completed(db, "evt_x", 100, "cs_unknown", "sub_X") == "ignored"


def test_an_older_event_cannot_undo_a_newer_one():
    db = _db_with_checkouts()
    apply_checkout_completed(db, "evt_1", 100, "cs_A", "sub_A")
    assert apply_subscription_deleted(db, "evt_2", 200, "sub_A") == "applied" and plan(db, "A") == "free"
    assert apply_checkout_completed(db, "evt_3", 100, "cs_A", "sub_A") == "stale" and plan(db, "A") == "free"
