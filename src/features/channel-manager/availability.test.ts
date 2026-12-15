import { describe, expect, it } from "vitest";
import {
  addDays,
  affectedWindow,
  availabilityForDates,
  availabilityFor,
  compactAvailability,
  compactRestrictions,
  dayState,
  daysBetween,
  effectiveAri,
  effectiveAriForRange,
  enumerateDates,
  enumerateNights,
  formatRate,
  hasConflict,
  rangesOverlap,
  resyncWindow,
  todayInTimezone,
} from "./availability.ts";

describe("date arithmetic", () => {
  it("adds days across months and leap years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-12-26", -1)).toBe("2026-12-25");
  });

  it("counts days and enumerates nights without the check-out date", () => {
    expect(daysBetween("2026-12-18", "2026-12-21")).toBe(3);
    expect(enumerateNights("2026-12-18", "2026-12-21")).toEqual(["2026-12-18", "2026-12-19", "2026-12-20"]);
    expect(enumerateNights("2026-12-18", "2026-12-18")).toEqual([]);
    expect(enumerateDates("2026-12-30", "2027-01-01")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01"]);
  });

  it("lets one guest check in the day another checks out", () => {
    expect(rangesOverlap("2026-12-18", "2026-12-21", "2026-12-21", "2026-12-23")).toBe(false);
    expect(rangesOverlap("2026-12-18", "2026-12-21", "2026-12-20", "2026-12-23")).toBe(true);
  });
});

describe("availability (AC-09, AC-04)", () => {
  const stay = { check_in_date: "2026-12-18", check_out_date: "2026-12-21" };
  const block = { start_date: "2026-12-26", end_date: "2026-12-28" };

  it("closes the booked nights but not the check-out night", () => {
    expect(availabilityFor("2026-12-18", [stay], [])).toBe(0);
    expect(availabilityFor("2026-12-20", [stay], [])).toBe(0);
    expect(availabilityFor("2026-12-21", [stay], [])).toBe(1);
    expect(availabilityFor("2026-12-17", [stay], [])).toBe(1);
  });

  it("blocks nights 26 and 27 only (AC-09)", () => {
    expect(availabilityForDates("2026-12-25", "2026-12-28", [], [block])).toEqual([
      { date: "2026-12-25", availability: 1 },
      { date: "2026-12-26", availability: 0 },
      { date: "2026-12-27", availability: 0 },
      { date: "2026-12-28", availability: 1 },
    ]);
  });

  it("shows the guest when a booking and a block cover the same night", () => {
    expect(dayState("2026-12-19", [stay], [{ start_date: "2026-12-19", end_date: "2026-12-20" }])).toBe("booked");
    expect(dayState("2026-12-26", [], [block])).toBe("blocked");
    expect(dayState("2026-12-30", [stay], [block])).toBe("open");
  });
});

describe("compactAvailability (NFR-03)", () => {
  it("joins neighbouring dates with the same availability", () => {
    const days = availabilityForDates("2026-12-15", "2026-12-31", [{ check_in_date: "2026-12-18", check_out_date: "2026-12-21" }], [{ start_date: "2026-12-26", end_date: "2026-12-28" }]);
    expect(compactAvailability(days)).toEqual([
      { date_from: "2026-12-15", date_to: "2026-12-17", availability: 1 },
      { date_from: "2026-12-18", date_to: "2026-12-20", availability: 0 },
      { date_from: "2026-12-21", date_to: "2026-12-25", availability: 1 },
      { date_from: "2026-12-26", date_to: "2026-12-27", availability: 0 },
      { date_from: "2026-12-28", date_to: "2026-12-31", availability: 1 },
    ]);
  });

  it("turns a full year with one stay into three ranges, not 365 entries", () => {
    const { from, to } = resyncWindow("2026-12-15");
    const days = availabilityForDates(from, to, [{ check_in_date: "2027-01-10", check_out_date: "2027-01-13" }], []);
    expect(days).toHaveLength(365);
    expect(compactAvailability(days)).toHaveLength(3);
  });

  it("does not join dates that are not neighbours and sorts its input", () => {
    expect(compactAvailability([
      { date: "2026-12-20", availability: 1 },
      { date: "2026-12-18", availability: 1 },
    ])).toEqual([
      { date_from: "2026-12-18", date_to: "2026-12-18", availability: 1 },
      { date_from: "2026-12-20", date_to: "2026-12-20", availability: 1 },
    ]);
  });
});

describe("restrictions (AC-10)", () => {
  const defaults = { base_rate: 185, default_min_stay: 2 };

  it("formats money with two places and inherits the defaults", () => {
    expect(formatRate(240)).toBe("240.00");
    expect(effectiveAri({ date: "2026-12-24", rate: null, min_stay_arrival: null, stop_sell: false }, defaults)).toEqual({
      date: "2026-12-24", rate: "185.00", min_stay_arrival: 2, stop_sell: false,
    });
  });

  it("compacts 24 to 31 December at 240.00 with a 2 night minimum into one segment", () => {
    const stored = enumerateDates("2026-12-24", "2026-12-31").map((date) => ({ date, rate: 240, min_stay_arrival: 2, stop_sell: false }));
    expect(compactRestrictions(effectiveAriForRange("2026-12-24", "2026-12-31", stored, defaults))).toEqual([
      { date_from: "2026-12-24", date_to: "2026-12-31", rate: "240.00", min_stay_arrival: 2, stop_sell: false },
    ]);
  });

  it("splits where the rate, minimum stay or stop sell changes", () => {
    const stored = [
      { date: "2026-12-25", rate: 220, min_stay_arrival: 3, stop_sell: false },
      { date: "2026-12-26", rate: 220, min_stay_arrival: 3, stop_sell: true },
    ];
    expect(compactRestrictions(effectiveAriForRange("2026-12-24", "2026-12-27", stored, defaults))).toEqual([
      { date_from: "2026-12-24", date_to: "2026-12-24", rate: "185.00", min_stay_arrival: 2, stop_sell: false },
      { date_from: "2026-12-25", date_to: "2026-12-25", rate: "220.00", min_stay_arrival: 3, stop_sell: false },
      { date_from: "2026-12-26", date_to: "2026-12-26", rate: "220.00", min_stay_arrival: 3, stop_sell: true },
      { date_from: "2026-12-27", date_to: "2026-12-27", rate: "185.00", min_stay_arrival: 2, stop_sell: false },
    ]);
  });
});

describe("conflicts (AC-08)", () => {
  const liam = { check_in_date: "2026-12-18", check_out_date: "2026-12-21" };

  it("flags a stay that overlaps another booking", () => {
    expect(hasConflict({ check_in_date: "2026-12-19", check_out_date: "2026-12-23" }, [liam], [])).toBe(true);
  });

  it("flags a stay that overlaps a manual block", () => {
    expect(hasConflict({ check_in_date: "2026-12-26", check_out_date: "2026-12-29" }, [], [{ start_date: "2026-12-27", end_date: "2026-12-28" }])).toBe(true);
  });

  it("does not flag back-to-back stays", () => {
    expect(hasConflict({ check_in_date: "2026-12-21", check_out_date: "2026-12-23" }, [liam], [])).toBe(false);
  });
});

describe("windows", () => {
  it("covers old and new dates of a modified booking", () => {
    expect(affectedWindow([{ start: "2026-12-18", end: "2026-12-21" }, { start: "2026-12-20", end: "2026-12-24" }])).toEqual({
      from: "2026-12-18",
      to: "2026-12-23",
    });
    expect(affectedWindow([])).toBeNull();
  });

  it("starts a resync today and reaches 365 days", () => {
    expect(resyncWindow("2026-12-15")).toEqual({ from: "2026-12-15", to: "2027-12-14" });
  });

  it("reads today in the property timezone", () => {
    const instant = new Date("2026-12-15T20:30:00.000Z");
    expect(todayInTimezone("Australia/Sydney", instant)).toBe("2026-12-16");
    expect(todayInTimezone("UTC", instant)).toBe("2026-12-15");
  });
});
