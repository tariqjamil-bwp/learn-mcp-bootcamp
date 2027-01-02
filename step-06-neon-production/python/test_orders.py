import pytest

from orders import OrderError, create_order, list_orders
from sales_sql_base import connect


@pytest.fixture()
def db():
    d = connect()
    for org in ("A", "B"):
        d.execute("INSERT INTO customers VALUES (?,1,'Ali','ali@x.pk','Karachi')", (org,))
        d.execute("INSERT INTO categories VALUES (?,1,'Food')", (org,))
        d.execute("INSERT INTO products VALUES (?,1,1,'Rice',100)", (org,))
    d.commit()
    return d


def test_pages_have_no_repeats_and_no_gaps_even_when_new_orders_arrive(db):
    for day in range(1, 6):
        create_order(db, "A", "ali@x.pk", [{"product": "Rice", "quantity": 1}], order_date=f"2027-01-0{day}")
    first = list_orders(db, "A", page_size=2)
    create_order(db, "A", "ali@x.pk", [{"product": "Rice", "quantity": 1}], order_date="2027-03-01")  # arrives mid-paging
    second = list_orders(db, "A", page_size=2, cursor=first["next_cursor"])
    third = list_orders(db, "A", page_size=2, cursor=second["next_cursor"])
    seen = [o["order_date"] for p in (first, second, third) for o in p["orders"]]
    assert seen == ["2027-01-05", "2027-01-04", "2027-01-03", "2027-01-02", "2027-01-01"]
    assert third["next_cursor"] is None


def test_bad_cursor_is_a_clear_error(db):
    with pytest.raises(OrderError):
        list_orders(db, "A", cursor="garbage")


def test_contains_filter_treats_percent_as_plain_text(db):
    create_order(db, "A", "ali@x.pk", [{"product": "Rice", "quantity": 1}])
    assert list_orders(db, "A", customer="%")["orders"] == []
    assert len(list_orders(db, "A", customer="ali")["orders"]) == 1


def test_create_order_is_all_or_nothing(db):
    with pytest.raises(OrderError):
        create_order(db, "A", "ali@x.pk", [{"product": "Rice", "quantity": 1}, {"product": "Ghost", "quantity": 1}])
    assert db.execute("SELECT count(*) FROM orders").fetchone()[0] == 0


def test_cannot_order_for_another_companys_customer(db):
    db.execute("INSERT INTO customers VALUES ('B',2,'Bob','bob@b.pk','Lahore')")
    with pytest.raises(OrderError):
        create_order(db, "A", "bob@b.pk", [{"product": "Rice", "quantity": 1}])


def test_price_is_copied_onto_the_line(db):
    o = create_order(db, "A", "ali@x.pk", [{"product": "Rice", "quantity": 2}])
    db.execute("UPDATE products SET list_price = 999 WHERE org_id='A'")  # catalogue changes later
    price = db.execute("SELECT unit_price FROM order_items WHERE order_id=?", (o["order_id"],)).fetchone()[0]
    assert price == 100


def test_other_company_never_sees_my_orders(db):
    create_order(db, "A", "ali@x.pk", [{"product": "Rice", "quantity": 1}])
    assert list_orders(db, "B")["orders"] == []
