from datetime import datetime, timedelta, timezone

import pytest

from notes import FakeKV, NoteNotFoundError, create_note, delete_note, get_note, list_notes

T0 = datetime(2027, 1, 1, tzinfo=timezone.utc)


def test_newest_note_is_listed_first():
    kv = FakeKV()
    create_note(kv, "Karachi Foods", "old", now=T0)
    create_note(kv, "Karachi Foods", "new", now=T0 + timedelta(days=1))
    assert [n["preview"] for n in list_notes(kv, 10)["notes"]] == ["new", "old"]


def test_filter_by_customer_and_total():
    kv = FakeKV()
    create_note(kv, "Karachi Foods", "a", now=T0)
    create_note(kv, "Lahore Steel", "b", now=T0 + timedelta(seconds=1))
    r = list_notes(kv, 10, customer="karachi")
    assert r["total"] == 1 and r["notes"][0]["customer"] == "Karachi Foods"


def test_limit_cuts_the_list_but_total_counts_all():
    kv = FakeKV()
    for i in range(5):
        create_note(kv, "A", f"n{i}", now=T0 + timedelta(seconds=i))
    r = list_notes(kv, 2)
    assert len(r["notes"]) == 2 and r["total"] == 5


def test_paging_finds_a_note_on_a_later_page():
    kv = FakeKV(page_size=2)
    notes = [create_note(kv, "A", f"n{i}", now=T0 + timedelta(seconds=i)) for i in range(5)]
    assert get_note(kv, notes[0].id).text == "n0"  # oldest is on the last page
    assert list_notes(kv, 10)["total"] == 5


def test_long_preview_is_cut_to_80_chars():
    kv = FakeKV()
    create_note(kv, "A", "x" * 200, now=T0)
    assert len(list_notes(kv, 1)["notes"][0]["preview"]) == 80


def test_delete_then_not_found():
    kv = FakeKV()
    n = create_note(kv, "A", "x", now=T0)
    delete_note(kv, n.id)
    assert get_note(kv, n.id) is None
    with pytest.raises(NoteNotFoundError):
        delete_note(kv, n.id)
