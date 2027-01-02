import base64

from events import EventStore, Receiver, record_order, sign, verify

SECRET = "whsec_" + base64.b64encode(b"0123456789abcdef0123456789abcdef").decode()


def order(i, total, date="2026-03-10"):
    return {"id": str(i), "total": total, "customer": "Ana", "date": date}


def test_threshold_fires_once_when_an_order_crosses_it():
    s = EventStore()
    record_order(s, order(1, 60), 60, 100)          # below
    record_order(s, order(2, 50), 110, 100)         # crosses
    record_order(s, order(3, 40), 150, 100)         # already above
    names = [r["name"] for r in s.rows]
    assert names.count("sales.threshold_reached") == 1
    assert [r for r in s.rows if r["name"] == "sales.threshold_reached"][0]["data"] == {"month": "2026-03", "total": 110, "threshold": 100}


def test_zero_threshold_means_no_target():
    s = EventStore()
    record_order(s, order(1, 5000), 5000, 0)
    assert [r["name"] for r in s.rows] == ["order.created"]


def test_same_fact_twice_is_ignored():
    s = EventStore()
    record_order(s, order(1, 10), 10, 0)
    record_order(s, order(1, 10), 10, 0)
    assert len(s.rows) == 1


def test_poll_never_repeats_or_skips():
    s = EventStore()
    first = s.poll("order.created", None)
    assert first["events"] == []
    for i in (1, 2, 3):
        record_order(s, order(i, 10), 10, 0)
    a = s.poll("order.created", first["cursor"], max_events=2)
    assert [e["event_id"] for e in a["events"]] == ["evt_order_1", "evt_order_2"] and a["has_more"]
    b = s.poll("order.created", a["cursor"], max_events=2)
    assert [e["event_id"] for e in b["events"]] == ["evt_order_3"] and not b["has_more"]
    assert s.poll("order.created", b["cursor"])["events"] == []


def test_signature_roundtrip_and_tamper_and_old_timestamp():
    body = '{"eventId":"evt_1"}'
    sig = sign(SECRET, "msg_evt_1", 1_700_000_000, body)
    assert verify(SECRET, "msg_evt_1", 1_700_000_000, body, sig, now=1_700_000_010)
    assert not verify(SECRET, "msg_evt_1", 1_700_000_000, body + " ", sig, now=1_700_000_010)   # body changed
    assert not verify(SECRET, "msg_evt_1", 1_700_000_000, body, sig, now=1_700_001_000)         # too old (replay)


def test_receiver_drops_a_duplicate_by_message_id():
    r = Receiver()
    assert r.handle("msg_evt_1", "x") is True
    assert r.handle("msg_evt_1", "x") is False
    assert len(r.handled) == 1
