from datetime import date

import pytest

from dashboard_core import fill_months, forecast_line, next_months, percent_change, period_range, previous_range

TODAY = date(2026, 12, 30)


@pytest.mark.parametrize(
    "period, start, end",
    [
        ("this_month", date(2026, 12, 1), date(2026, 12, 31)),
        ("last_month", date(2026, 11, 1), date(2026, 11, 30)),
        ("this_quarter", date(2026, 10, 1), date(2026, 12, 31)),
        ("last_quarter", date(2026, 7, 1), date(2026, 9, 30)),
        ("year_to_date", date(2026, 1, 1), date(2026, 12, 30)),
        ("last_12_months", date(2026, 1, 1), date(2026, 12, 31)),
        ("all", None, None),
    ],
)
def test_period_range(period, start, end):
    r = period_range(period, TODAY)
    assert (r.start, r.end) == (start, end)


def test_year_boundary_and_leap_year():
    r = period_range("last_quarter", date(2027, 1, 15))
    assert (r.start, r.end) == (date(2026, 10, 1), date(2026, 12, 31))
    assert period_range("this_month", date(2028, 2, 10)).end == date(2028, 2, 29)


def test_previous_range():
    p = previous_range(period_range("last_quarter", TODAY))
    assert (p.start, p.end) == (date(2026, 4, 1), date(2026, 6, 30))  # the quarter before, not a 92-day window
    p = previous_range(period_range("last_12_months", TODAY))
    assert (p.start, p.end) == (date(2025, 1, 1), date(2025, 12, 31))
    p = previous_range(period_range("year_to_date", TODAY))  # not whole months: shifts back by 364 days
    assert (p.start, p.end) == (date(2025, 1, 2), date(2025, 12, 31))
    assert previous_range(period_range("all", TODAY)) is None


def test_percent_change():
    assert percent_change(110, 100) == 10
    assert percent_change(90, 120) == -25
    assert percent_change(1, 3) == -66.7
    assert percent_change(5, 0) is None


def test_fill_and_next_months():
    assert [v for _, v in fill_months({"2026-01": 5, "2026-04": 7})] == [5, 0, 0, 7]
    assert fill_months({}) == []
    assert next_months("2026-11", 3) == ["2026-12", "2027-01", "2027-02"]


def test_forecast_continues_a_straight_line():
    history = [(m, 100 + 10 * i) for i, m in enumerate(["2026-01", "2026-02", "2026-03", "2026-04"])]
    assert forecast_line(history, 2) == (10, [("2026-05", 140), ("2026-06", 150)])


def test_forecast_never_below_zero_and_needs_three_months():
    falling = [(m, 20 - 10 * i) for i, m in enumerate(["2026-01", "2026-02", "2026-03"])]
    assert [v for _, v in forecast_line(falling, 3)[1]] == [0, 0, 0]
    assert forecast_line([("2026-01", 1), ("2026-02", 2)], 3) is None
