import sqlite3

from order_imports import World, check_row, header_matches, parse_csv, process_message, start_import, to_batches

HEADER = "customer_email,product,quantity,order_date\n"


def world() -> World:
    w = World()
    w.members.add(("acme", "ana"))
    w.customers.add(("acme", "buyer@acme.test"))
    return w


def count(w: World, table: str) -> int:
    return w.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]


def test_csv_quotes_and_header():
    assert parse_csv('a,"Smith, Ana","say ""hi"""\n\n') == [["a", "Smith, Ana", 'say "hi"']]
    assert header_matches(["\ufeffCustomer_Email", " product", "quantity", "order_date"])
    assert not header_matches(["product", "customer_email", "quantity", "order_date"])


def test_batches_are_numbered_from_one():
    batches = to_batches([[str(n)] for n in range(7)], 3)
    assert [[n for n, _ in b] for b in batches] == [[1, 2, 3], [4, 5, 6], [7]]


def test_good_and_bad_rows_and_fixed_reasons():
    w = world()
    text = HEADER + "buyer@acme.test,Widget,2,\nghost@acme.test,Widget,1,\nbuyer@acme.test,Widget,0,\n"
    import_id = start_import(w, "acme", "ana", text)
    assert process_message(w, w.queue[0]) == "processed"
    assert count(w, "orders") == 1
    reasons = dict(w.db.execute("SELECT row_no, reason FROM import_rows WHERE status='failed'").fetchall())
    assert reasons == {2: "No customer with that email in your company.", 3: "quantity must be a whole number from 1 to 1000."}
    assert "ghost" not in str(reasons)
    assert import_id


def test_same_message_twice_makes_no_second_order():
    w = world()
    start_import(w, "acme", "ana", HEADER + "buyer@acme.test,Widget,1,\n" * 3)
    msg = w.queue[0]
    process_message(w, msg)
    process_message(w, msg)  # delivered again
    assert count(w, "orders") == 3


def test_removed_person_is_refused_mid_import():
    w = world()
    start_import(w, "acme", "ana", HEADER + "buyer@acme.test,Widget,1,\n" * 120)
    assert len(w.queue) == 3
    assert process_message(w, w.queue[0]) == "processed"
    w.members.discard(("acme", "ana"))
    assert process_message(w, w.queue[1]) == "refused"
    assert process_message(w, w.queue[2]) == "refused"
    assert count(w, "orders") == 50


def test_another_companys_import_id_is_dropped():
    w = world()
    w.members.add(("zed", "zoe"))
    import_id = start_import(w, "acme", "ana", HEADER + "buyer@acme.test,Widget,1,\n")
    forged = {"org_id": "zed", "user_id": "zoe", "import_id": import_id, "rows": [(1, ["buyer@acme.test", "Widget", "1", ""])]}
    assert process_message(w, forged) == "dropped"
    assert count(w, "orders") == 0
    assert check_row(["a@b.co", "W", "1", ""]) is None
