"""Step 19, Python twin of src/dashboard-core.ts: periods, percent change and the forecast line.

Same rules, same numbers. Read this first if TypeScript is slow going; the TypeScript file is the one that ships.
Run the tests:  uv run pytest -q   (or: python -m pytest -q)
"""
from __future__ import annotations

from calendar import monthrange
from dataclasses import dataclass
from datetime import date, timedelta

PERIODS = ("this_month", "last_month", "this_quarter", "last_quarter", "year_to_date", "last_12_months", "all")
MIN_FORECAST_MONTHS = 3


@dataclass(frozen=True)
class Range:
    label: str
    start: date | None  # TypeScript calls this `from`
    end: date | None  # TypeScript calls this `to`


def _month_start(year: int, month: int) -> date:
    """First day of a month. `month` may be 0 or negative or above 12: it rolls over into other years,
    like JavaScript's Date.UTC does (month 0 here means December of the year before)."""
    year += (month - 1) // 12
    month = (month - 1) % 12 + 1
    return date(year, month, 1)


def _month_end(year: int, month: int) -> date:
    first = _month_start(year, month)
    return date(first.year, first.month, monthrange(first.year, first.month)[1])


def period_range(period: str, today: date) -> Range:
    y, m = today.year, today.month  # Python months run 1..12 (JavaScript's run 0..11)
    q = (m - 1) // 3 * 3 + 1  # first month of this quarter
    if period == "this_month":
        return Range("this month", _month_start(y, m), _month_end(y, m))
    if period == "last_month":
        return Range("last month", _month_start(y, m - 1), _month_end(y, m - 1))
    if period == "this_quarter":
        return Range("this quarter", _month_start(y, q), _month_end(y, q + 2))
    if period == "last_quarter":
        return Range("last quarter", _month_start(y, q - 3), _month_end(y, q - 1))
    if period == "year_to_date":
        return Range("this year so far", date(y, 1, 1), today)
    if period == "last_12_months":
        return Range("the last 12 months", _month_start(y, m - 11), _month_end(y, m))
    if period == "all":
        return Range("all time", None, None)
    raise ValueError(f"unknown period: {period}")


def previous_range(r: Range) -> Range | None:
    """The stretch of the same size that ends the day before `r` starts. Whole calendar months shift back by whole months."""
    if r.start is None or r.end is None:
        return None
    ends_month = (r.end + timedelta(days=1)).day == 1
    if r.start.day == 1 and ends_month:
        months = (r.end.year - r.start.year) * 12 + (r.end.month - r.start.month) + 1
        return Range("the period before", _month_start(r.start.year, r.start.month - months), _month_end(r.start.year, r.start.month - 1))
    days = (r.end - r.start).days + 1
    prev_end = r.start - timedelta(days=1)
    return Range("the period before", prev_end - timedelta(days=days - 1), prev_end)


def percent_change(now: float, before: float) -> float | None:
    """One decimal. None when the old value is 0: a change from nothing is not a percent."""
    if before == 0:
        return None
    return round((now - before) / before * 100, 1)


def fill_months(points: dict[str, float]) -> list[tuple[str, float]]:
    """Put a 0 in every month with no sales, so a quiet month pulls the line down instead of vanishing."""
    if not points:
        return []
    keys = sorted(points)
    y, m = map(int, keys[0].split("-"))
    end_y, end_m = map(int, keys[-1].split("-"))
    out: list[tuple[str, float]] = []
    while (y, m) <= (end_y, end_m):
        key = f"{y}-{m:02d}"
        out.append((key, points.get(key, 0)))
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def next_months(last: str, count: int) -> list[str]:
    y, m = map(int, last.split("-"))
    out = []
    for _ in range(count):
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
        out.append(f"{y}-{m:02d}")
    return out


def forecast_line(history: list[tuple[str, float]], ahead: int) -> tuple[float, list[tuple[str, float]]] | None:
    """Least-squares straight line through the months, carried `ahead` months forward.

    An ESTIMATE from past sales only. Returns (slope per month, projected months), or None with fewer than 3 months.
    """
    n = len(history)
    if n < MIN_FORECAST_MONTHS or ahead < 1:
        return None
    mean_x = (n - 1) / 2
    mean_y = sum(v for _, v in history) / n
    num = sum((x - mean_x) * (history[x][1] - mean_y) for x in range(n))
    den = sum((x - mean_x) ** 2 for x in range(n))
    slope = 0 if den == 0 else num / den
    intercept = mean_y - slope * mean_x
    months = next_months(history[-1][0], ahead)
    projected = [(month, max(0, round(intercept + slope * (n + i), 2))) for i, month in enumerate(months)]
    return round(slope, 2), projected
