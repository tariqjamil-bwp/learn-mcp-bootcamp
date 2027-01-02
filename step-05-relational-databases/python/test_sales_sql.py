import pytest

from sales_sql import ask, connect, flat_anomalies


@pytest.fixture()
def db():
    d = connect()
    for org, city in (("A", "Karachi"), ("B", "Lahore")):
        d.execute("INSERT INTO customers VALUES (?,1,?,?,?)", (org, f"Cust {org}", f"{org}@x.pk", city))
        d.execute("INSERT INTO categories VALUES (?,1,'Food')", (org,))
        d.execute("INSERT INTO products VALUES (?,1,1,'Rice',100)", (org,))
        d.execute("INSERT INTO products VALUES (?,2,1,'Unsold',5)", (org,))
    # company A: 2 orders; company B: one BIG order that must never show up for A
    d.execute("INSERT INTO orders VALUES ('A',1,'A-1',1,'2027-01-05')")
    d.execute("INSERT INTO orders VALUES ('A',2,'A-2',1,'2027-02-05')")
    d.execute("INSERT INTO orders VALUES ('B',1,'B-1',1,'2027-01-09')")
    d.execute("INSERT INTO order_items VALUES ('A',1,1,2,100)")
    d.execute("INSERT INTO order_items VALUES ('A',2,1,1,90)")   # sold at a different price than list
    d.execute("INSERT INTO order_items VALUES ('B',1,1,1000,100)")
    return d


def test_monthly_revenue_is_only_my_company(db):
    rows = ask(db, "monthly_revenue", "A")
    assert rows == [{"month": "2027-01", "revenue": 200.0, "orders": 1},
                    {"month": "2027-02", "revenue": 90.0, "orders": 1}]


def test_date_range_limits_months(db):
    assert [r["month"] for r in ask(db, "monthly_revenue", "A", date_from="2027-02-01")] == ["2027-02"]


def test_top_products_uses_the_price_charged_not_the_list_price(db):
    assert ask(db, "top_products", "A")[0]["revenue"] == 290.0


def test_other_company_sees_its_own_numbers(db):
    assert ask(db, "best_customers", "B")[0]["revenue"] == 100000.0


def test_unknown_company_gets_nothing_not_everything(db):
    assert ask(db, "monthly_revenue", "nobody") == []


def test_never_sold(db):
    assert [r["product"] for r in ask(db, "products_never_sold", "A")] == ["Unsold"]


def test_question_name_is_a_whitelist(db):
    with pytest.raises(ValueError):
        ask(db, "DROP TABLE orders", "A")


def test_flat_sheet_lets_one_customer_have_two_cities(db):
    db.execute("INSERT INTO flat_sales VALUES ('1','2027-01-01','Ali','ali@x.pk','Karachi','Rice',1,100)")
    db.execute("INSERT INTO flat_sales VALUES ('2','2027-02-01','Ali','ali@x.pk','Lahore','Rice',1,100)")
    assert flat_anomalies(db)[0]["customer"] == "Ali"
