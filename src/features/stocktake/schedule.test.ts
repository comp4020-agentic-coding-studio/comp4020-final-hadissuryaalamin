import { describe, expect, it } from "vitest";
import type { Frequency } from "./types.ts";
import {
  NO_SUPPLIER_ORDER_DAYS,
  STOCKTAKE_TIME_ZONE,
  addDays,
  coverPctForDate,
  dueItems,
  dueState,
  firstMondayOfMonth,
  followUpAfterCount,
  isFirstMonday,
  isOrderDay,
  isoWeekday,
  nextOrderDay,
  scheduledDate,
  stocktakeDate,
  type DueCandidate,
} from "./schedule.ts";

const FREQUENCIES: Record<Frequency, number> = {
  daily: 25,
  twice_weekly: 37,
  weekly: 26,
  monthly: 144,
};

const capitalLinen = [1, 2, 3, 4, 5, 6, 7];
const mondayThursday = [1, 4];

function catalog(last: Partial<Record<Frequency, string | null>> = {}): DueCandidate[] {
  const items: DueCandidate[] = [];
  let id = 0;
  for (const frequency of ["daily", "twice_weekly", "weekly", "monthly"] as const) {
    for (let index = 0; index < FREQUENCIES[frequency]; index++) {
      items.push({
        item_id: ++id,
        active: true,
        count_frequency: frequency,
        follow_up_since: null,
        order_days: mondayThursday,
        last_counted_on: last[frequency] ?? null,
      });
    }
  }
  return items;
}

function dueCount(items: readonly DueCandidate[], countDate: string): number {
  return dueItems(items, countDate).length;
}

function candidate(overrides: Partial<DueCandidate> = {}): DueCandidate {
  return {
    item_id: 1,
    active: true,
    count_frequency: "weekly",
    follow_up_since: null,
    order_days: mondayThursday,
    last_counted_on: "2026-01-05",
    ...overrides,
  };
}

describe("Sydney local date", () => {
  it("uses Australia/Sydney by default and rolls over before UTC does", () => {
    expect(STOCKTAKE_TIME_ZONE).toBe("Australia/Sydney");
    expect(stocktakeDate(new Date("2026-12-13T14:30:00Z"))).toBe("2026-12-14");
    expect(stocktakeDate(new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01");
    expect(stocktakeDate(new Date("2026-06-30T14:30:00Z"))).toBe("2026-07-01");
    expect(stocktakeDate(new Date("2026-12-13T14:30:00Z"), "UTC")).toBe("2026-12-13");
  });

  it("formats and adds whole local dates without browser time zones", () => {
    expect(isoWeekday("2026-01-05")).toBe(1);
    expect(isoWeekday("2026-01-08")).toBe(4);
    expect(isoWeekday("2026-01-11")).toBe(7);
    expect(addDays("2026-01-05", 3)).toBe("2026-01-08");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-01-05", -5)).toBe("2025-12-31");
    expect(addDays("2028-02-28", 2)).toBe("2028-03-01");
  });
});

describe("frequency schedules", () => {
  it("finds the first Monday of a month and recognises it", () => {
    expect(firstMondayOfMonth("2026-01-01")).toBe("2026-01-05");
    expect(firstMondayOfMonth("2026-02-01")).toBe("2026-02-02");
    expect(firstMondayOfMonth("2026-06-15")).toBe("2026-06-01");
    expect(isFirstMonday("2026-01-05")).toBe(true);
    expect(isFirstMonday("2026-02-02")).toBe(true);
    expect(isFirstMonday("2026-02-09")).toBe(false);
  });

  it("uses the latest scheduled date on or before the count date", () => {
    expect(scheduledDate("daily", "2026-01-07")).toBe("2026-01-07");
    expect(scheduledDate("twice_weekly", "2026-01-05")).toBe("2026-01-05");
    expect(scheduledDate("twice_weekly", "2026-01-06")).toBe("2026-01-05");
    expect(scheduledDate("twice_weekly", "2026-01-07")).toBe("2026-01-05");
    expect(scheduledDate("twice_weekly", "2026-01-08")).toBe("2026-01-08");
    expect(scheduledDate("twice_weekly", "2026-01-10")).toBe("2026-01-08");
    expect(scheduledDate("twice_weekly", "2026-01-11")).toBe("2026-01-08");
    expect(scheduledDate("weekly", "2026-01-14")).toBe("2026-01-12");
    expect(scheduledDate("monthly", "2026-02-01")).toBe("2026-01-05");
    expect(scheduledDate("monthly", "2026-02-02")).toBe("2026-02-02");
    expect(scheduledDate("monthly", "2026-02-08")).toBe("2026-02-02");
    expect(scheduledDate("monthly", "2026-03-01")).toBe("2026-02-02");
  });
});

describe("supplier order days", () => {
  it("uses the supplier's ISO weekdays and Monday/Thursday for No supplier", () => {
    expect(NO_SUPPLIER_ORDER_DAYS).toEqual([1, 4]);
    expect(isOrderDay(capitalLinen, "2026-01-06")).toBe(true);
    expect(isOrderDay(mondayThursday, "2026-01-06")).toBe(false);
    expect(isOrderDay(mondayThursday, "2026-01-08")).toBe(true);
    expect(isOrderDay(null, "2026-01-06")).toBe(false);
    expect(isOrderDay(null, "2026-01-08")).toBe(true);
  });

  it("finds the next order date, optionally including today", () => {
    expect(nextOrderDay(mondayThursday, "2026-01-06")).toBe("2026-01-08");
    expect(nextOrderDay(mondayThursday, "2026-01-08")).toBe("2026-01-12");
    expect(nextOrderDay(mondayThursday, "2026-01-08", true)).toBe("2026-01-08");
    expect(nextOrderDay(null, "2026-01-06")).toBe("2026-01-08");
    expect(nextOrderDay(capitalLinen, "2026-01-06")).toBe("2026-01-07");
  });

  it("applies weekend cover only on the supplier's cover day", () => {
    const supplier = { cover_day: 4, cover_pct: 10 };
    expect(coverPctForDate(supplier, "2026-01-15")).toBe(10);
    expect(coverPctForDate(supplier, "2026-01-14")).toBe(0);
    expect(coverPctForDate(supplier, "2026-01-16")).toBe(0);
    expect(coverPctForDate({ cover_day: null, cover_pct: 10 }, "2026-01-15")).toBe(0);
    expect(coverPctForDate(null, "2026-01-15")).toBe(0);
  });
});

describe("due items", () => {
  it("includes all 232 items on the first count, whatever its weekday", () => {
    expect(dueCount(catalog(), "2026-01-05")).toBe(232);
    expect(dueCount(catalog(), "2026-01-06")).toBe(232);
    expect(dueCount(catalog(), "2026-01-08")).toBe(232);
  });

  it("produces 25, 88, 62 and 232 items from a synthetic history", () => {
    const firstMonday = "2026-01-05";
    const allLast = { daily: firstMonday, twice_weekly: firstMonday, weekly: firstMonday, monthly: firstMonday };

    // Tuesday after the first full Monday count.
    expect(dueCount(catalog(allLast), "2026-01-06")).toBe(25);

    // The next Monday: daily plus twice-weekly plus weekly.
    expect(dueCount(catalog(allLast), "2026-01-12")).toBe(88);

    // Thursday after the 88-item Monday count.
    const afterMonday = { ...allLast, daily: "2026-01-12", twice_weekly: "2026-01-12", weekly: "2026-01-12" };
    expect(dueCount(catalog(afterMonday), "2026-01-15")).toBe(62);

    // First Monday of the next month: all four frequencies are due.
    const afterThursday = { ...afterMonday, daily: "2026-01-15", twice_weekly: "2026-01-15" };
    expect(dueCount(catalog(afterThursday), "2026-02-02")).toBe(232);
  });

  it("keeps a missed item due and reports it as scheduled", () => {
    expect(dueState(candidate({ count_frequency: "daily", last_counted_on: "2026-01-05" }), "2026-01-07"))
      .toEqual({ due: true, reason: "scheduled" });
    expect(dueState(candidate({
      count_frequency: "twice_weekly", last_counted_on: "2026-01-01",
    }), "2026-01-06")).toEqual({ due: true, reason: "scheduled" });
    expect(dueState(candidate({
      count_frequency: "weekly", last_counted_on: "2025-12-29",
    }), "2026-01-07")).toEqual({ due: true, reason: "scheduled" });
  });

  it("does not make an up-to-date item due on a later scheduled day", () => {
    expect(dueState(candidate({ count_frequency: "daily", last_counted_on: "2026-01-05" }), "2026-01-05"))
      .toEqual({ due: false, reason: null });
    expect(dueState(candidate({ count_frequency: "twice_weekly", last_counted_on: "2026-01-08" }), "2026-01-10"))
      .toEqual({ due: false, reason: null });
    expect(dueState(candidate({ count_frequency: "weekly", last_counted_on: "2026-01-12" }), "2026-01-14"))
      .toEqual({ due: false, reason: null });
    expect(dueState(candidate({ count_frequency: "monthly", last_counted_on: "2026-01-05" }), "2026-01-20"))
      .toEqual({ due: false, reason: null });
  });

  it("makes follow-up items due only on an order day that has arrived", () => {
    expect(dueState(candidate({ follow_up_since: "2026-01-06" }), "2026-01-08"))
      .toEqual({ due: true, reason: "follow_up" });
    expect(dueState(candidate({ follow_up_since: "2026-01-06" }), "2026-01-07"))
      .toEqual({ due: false, reason: null });
    expect(dueState(candidate({ follow_up_since: "2026-01-09" }), "2026-01-08"))
      .toEqual({ due: false, reason: null });
    expect(dueState(candidate({ follow_up_since: "2026-01-06", order_days: null }), "2026-01-08"))
      .toEqual({ due: true, reason: "follow_up" });
  });

  it("keeps a scheduled reason ahead of follow-up and ignores inactive items", () => {
    expect(dueState(candidate({
      count_frequency: "twice_weekly", last_counted_on: "2026-01-01", follow_up_since: "2026-01-06",
    }), "2026-01-06")).toEqual({ due: true, reason: "scheduled" });
    expect(dueState(candidate({ active: false, last_counted_on: null }), "2026-01-06"))
      .toEqual({ due: false, reason: null });
  });

  it("covers the AC-25 monthly short item and the AC-23 order-day split", () => {
    expect(dueState(candidate({
      count_frequency: "monthly", last_counted_on: "2026-01-05", follow_up_since: "2026-01-06",
    }), "2026-01-08")).toEqual({ due: true, reason: "follow_up" });

    expect(isOrderDay(capitalLinen, "2026-01-06")).toBe(true);
    expect(isOrderDay(mondayThursday, "2026-01-06")).toBe(false);
    expect(isOrderDay(capitalLinen, "2026-01-08")).toBe(true);
    expect(isOrderDay(mondayThursday, "2026-01-08")).toBe(true);
  });

  it("uses the count date it was given, so a late submission keeps Monday's list", () => {
    const monday = catalog({ daily: "2026-01-05", twice_weekly: "2026-01-05", weekly: "2026-01-05", monthly: "2026-01-05" });
    expect(dueCount(monday, "2026-01-12")).toBe(88);
    expect(isOrderDay(mondayThursday, "2026-01-12")).toBe(true);
    expect(nextOrderDay(mondayThursday, "2026-01-12")).toBe("2026-01-15");
  });
});

describe("follow-up retention", () => {
  it("clears only an answered follow-up on an order day", () => {
    expect(followUpAfterCount(null, "2026-01-08", true)).toBeNull();
    expect(followUpAfterCount("2026-01-06", "2026-01-08", true)).toBeNull();
    expect(followUpAfterCount("2026-01-06", "2026-01-08", false)).toBe("2026-01-06");
  });

  it("keeps a follow-up set after the count date", () => {
    expect(followUpAfterCount("2026-01-09", "2026-01-08", true)).toBe("2026-01-09");
    expect(followUpAfterCount("2026-01-01", "2026-01-08", false)).toBe("2026-01-01");
  });
});
