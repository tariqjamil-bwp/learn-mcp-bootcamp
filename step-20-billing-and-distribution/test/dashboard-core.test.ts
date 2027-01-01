// Step 19: the pure half of the dashboard. No database, no Worker: dates, percentages and the forecast line.
import { describe, expect, it } from "vitest";
import { fillMonths, forecastLine, nextMonths, percentChange, periodRange, previousRange } from "../src/dashboard-core";

const TODAY = new Date("2026-12-30T10:00:00Z");

describe("periodRange: the server works out 'last quarter', the model never does date maths", () => {
  it.each([
    ["this_month", "2026-12-01", "2026-12-31"],
    ["last_month", "2026-11-01", "2026-11-30"],
    ["this_quarter", "2026-10-01", "2026-12-31"],
    ["last_quarter", "2026-07-01", "2026-09-30"],
    ["year_to_date", "2026-01-01", "2026-12-30"],
    ["last_12_months", "2026-01-01", "2026-12-31"],
    ["all", null, null],
  ] as const)("%s", (period, from, to) => {
    expect(periodRange(period, TODAY)).toMatchObject({ from, to });
  });

  it("crosses a year boundary: in January, 'last quarter' is October to December of the year before", () => {
    expect(periodRange("last_quarter", new Date("2027-01-15T00:00:00Z"))).toMatchObject({ from: "2026-10-01", to: "2026-12-31" });
    expect(periodRange("last_month", new Date("2027-01-15T00:00:00Z"))).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("handles a leap-year February", () => {
    expect(periodRange("this_month", new Date("2028-02-10T00:00:00Z")).to).toBe("2028-02-29");
  });
});

describe("previousRange and percentChange", () => {
  it("is the stretch of the same length that ends the day before", () => {
    expect(previousRange({ label: "x", from: "2026-07-01", to: "2026-09-30" })).toMatchObject({ from: "2026-04-01", to: "2026-06-30" });
    expect(previousRange({ label: "x", from: "2026-11-01", to: "2026-11-30" })).toMatchObject({ from: "2026-10-01", to: "2026-10-31" });
    expect(previousRange(periodRange("last_12_months", TODAY))).toMatchObject({ from: "2025-01-01", to: "2025-12-31" });
    // A range that is not whole months shifts back by its number of days.
    expect(previousRange({ label: "x", from: "2026-01-01", to: "2026-12-30" })).toMatchObject({ from: "2025-01-02", to: "2025-12-31" }); // 364 days
  });
  it("is null for all time (nothing came before it)", () => {
    expect(previousRange(periodRange("all", TODAY))).toBeNull();
  });
  it("rounds to one decimal, and refuses a change from zero", () => {
    expect(percentChange(110, 100)).toBe(10);
    expect(percentChange(90, 120)).toBe(-25);
    expect(percentChange(1, 3)).toBe(-66.7);
    expect(percentChange(5, 0)).toBeNull();
  });
});

describe("forecast", () => {
  it("fills a quiet month with 0 instead of skipping it", () => {
    expect(fillMonths([{ month: "2026-01", revenue: 5 }, { month: "2026-04", revenue: 7 }]).map((p) => p.revenue)).toEqual([5, 0, 0, 7]);
    expect(fillMonths([])).toEqual([]);
  });
  it("counts months across a year end", () => {
    expect(nextMonths("2026-11", 3)).toEqual(["2026-12", "2027-01", "2027-02"]);
  });
  it("continues a straight line exactly", () => {
    const history = ["2026-01", "2026-02", "2026-03", "2026-04"].map((month, i) => ({ month, revenue: 100 + 10 * i }));
    expect(forecastLine(history, 2)).toEqual({ slopePerMonth: 10, projected: [{ month: "2026-05", revenue: 140 }, { month: "2026-06", revenue: 150 }] });
  });
  it("a flat history gives a flat forecast, and a falling one never goes below 0", () => {
    const flat = ["2026-01", "2026-02", "2026-03"].map((month) => ({ month, revenue: 50 }));
    expect(forecastLine(flat, 1)!.projected[0]!.revenue).toBe(50);
    const falling = ["2026-01", "2026-02", "2026-03"].map((month, i) => ({ month, revenue: 20 - 10 * i }));
    expect(forecastLine(falling, 3)!.projected.map((p) => p.revenue)).toEqual([0, 0, 0]);
  });
  it("refuses to guess from fewer than 3 months", () => {
    expect(forecastLine([{ month: "2026-01", revenue: 1 }, { month: "2026-02", revenue: 2 }], 3)).toBeNull();
    expect(forecastLine([], 3)).toBeNull();
  });
});
