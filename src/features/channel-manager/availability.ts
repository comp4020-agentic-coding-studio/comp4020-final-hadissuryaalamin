// Pure Channel Manager calculations (FR-12, FR-17..FR-19, NFR-03). No database
// and no network: dates are `YYYY-MM-DD` strings and a stay or block covers the
// half-open range [start, end), so the check-out night is never occupied. A
// StayCrew property is one unit, so availability is only ever 0 or 1.

export type Availability = 0 | 1;
export type DayState = "open" | "booked" | "blocked";

export type StayRange = { check_in_date: string; check_out_date: string };
export type BlockRange = { start_date: string; end_date: string };

export type AvailabilityRange = { date_from: string; date_to: string; availability: Availability };

export type AriDay = { date: string; rate: number | null; min_stay_arrival: number | null; stop_sell: boolean };
export type AriDefaults = { base_rate: number; default_min_stay: number };
export type EffectiveAriDay = { date: string; rate: string; min_stay_arrival: number; stop_sell: boolean };
export type RestrictionRange = {
  date_from: string;
  date_to: string;
  rate: string;
  min_stay_arrival: number;
  stop_sell: boolean;
};

/** How far ahead a full resync reaches. */
export const RESYNC_DAYS = 365;

const MS_PER_DAY = 86_400_000;

function toTime(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`);
}

export function addDays(date: string, days: number): string {
  return new Date(toTime(date) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Whole days from `start` to `end` (end - start). */
export function daysBetween(start: string, end: string): number {
  return Math.round((toTime(end) - toTime(start)) / MS_PER_DAY);
}

/** Every night of [start, end): the check-out date is excluded. */
export function enumerateNights(start: string, end: string): string[] {
  const nights: string[] = [];
  for (let date = start; date < end; date = addDays(date, 1)) nights.push(date);
  return nights;
}

/** Every date of [from, to], both included. */
export function enumerateDates(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** Half-open overlap: touching ranges (one ends the day the next starts) do not
 * overlap, so a guest can check in on the day another checks out. */
export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function occupiedBy(date: string, stays: readonly StayRange[]): boolean {
  return stays.some((stay) => stay.check_in_date <= date && date < stay.check_out_date);
}

function blockedBy(date: string, blocks: readonly BlockRange[]): boolean {
  return blocks.some((block) => block.start_date <= date && date < block.end_date);
}

/** A booking wins over a block when both cover the night, so the Calendar shows
 * the guest. Pass only active (confirmed) bookings. */
export function dayState(date: string, stays: readonly StayRange[], blocks: readonly BlockRange[]): DayState {
  if (occupiedBy(date, stays)) return "booked";
  if (blockedBy(date, blocks)) return "blocked";
  return "open";
}

export function availabilityFor(date: string, stays: readonly StayRange[], blocks: readonly BlockRange[]): Availability {
  return dayState(date, stays, blocks) === "open" ? 1 : 0;
}

/** Availability for every date of [from, to], both included. */
export function availabilityForDates(
  from: string,
  to: string,
  stays: readonly StayRange[],
  blocks: readonly BlockRange[],
): { date: string; availability: Availability }[] {
  return enumerateDates(from, to).map((date) => ({ date, availability: availabilityFor(date, stays, blocks) }));
}

/** Joins neighbouring dates with the same availability into one range, so a
 * 365-day push is a handful of entries instead of 365 (NFR-03). */
export function compactAvailability(days: readonly { date: string; availability: Availability }[]): AvailabilityRange[] {
  const ranges: AvailabilityRange[] = [];
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = ranges[ranges.length - 1];
    if (last && last.availability === day.availability && addDays(last.date_to, 1) === day.date) {
      last.date_to = day.date;
    } else {
      ranges.push({ date_from: day.date, date_to: day.date, availability: day.availability });
    }
  }
  return ranges;
}

/** Channex wants money as a decimal string with two places. */
export function formatRate(rate: number): string {
  return rate.toFixed(2);
}

/** A null rate or minimum stay inherits the property's default (system-design §5). */
export function effectiveAri(day: AriDay, defaults: AriDefaults): EffectiveAriDay {
  return {
    date: day.date,
    rate: formatRate(day.rate ?? defaults.base_rate),
    min_stay_arrival: day.min_stay_arrival ?? defaults.default_min_stay,
    stop_sell: day.stop_sell,
  };
}

/** Joins neighbouring dates with identical rate, minimum stay and stop sell. */
export function compactRestrictions(days: readonly EffectiveAriDay[]): RestrictionRange[] {
  const ranges: RestrictionRange[] = [];
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = ranges[ranges.length - 1];
    if (
      last &&
      last.rate === day.rate &&
      last.min_stay_arrival === day.min_stay_arrival &&
      last.stop_sell === day.stop_sell &&
      addDays(last.date_to, 1) === day.date
    ) {
      last.date_to = day.date;
    } else {
      ranges.push({
        date_from: day.date,
        date_to: day.date,
        rate: day.rate,
        min_stay_arrival: day.min_stay_arrival,
        stop_sell: day.stop_sell,
      });
    }
  }
  return ranges;
}

/** Overlays stored per-date overrides on the defaults for every date of
 * [from, to] and returns effective values, ready to compact. */
export function effectiveAriForRange(
  from: string,
  to: string,
  stored: readonly AriDay[],
  defaults: AriDefaults,
): EffectiveAriDay[] {
  const byDate = new Map(stored.map((day) => [day.date, day]));
  return enumerateDates(from, to).map((date) =>
    effectiveAri(byDate.get(date) ?? { date, rate: null, min_stay_arrival: null, stop_sell: false }, defaults),
  );
}

/** FR-13: a booking conflicts when another confirmed booking or any block
 * covers one of its nights. Pass the other bookings, not this one. */
export function hasConflict(stay: StayRange, otherStays: readonly StayRange[], blocks: readonly BlockRange[]): boolean {
  return (
    otherStays.some((other) => rangesOverlap(stay.check_in_date, stay.check_out_date, other.check_in_date, other.check_out_date)) ||
    blocks.some((block) => rangesOverlap(stay.check_in_date, stay.check_out_date, block.start_date, block.end_date))
  );
}

/** The window a booking change can affect: its old and new dates together. */
export function affectedWindow(ranges: readonly { start: string; end: string }[]): { from: string; to: string } | null {
  if (ranges.length === 0) return null;
  const from = ranges.map((range) => range.start).sort()[0];
  // The last affected night is the day before the latest check-out.
  const lastEnd = ranges.map((range) => range.end).sort().at(-1)!;
  return { from, to: addDays(lastEnd, -1) };
}

/** Today's date in the property's timezone, as YYYY-MM-DD. */
export function todayInTimezone(timezone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The 365-day window a full resync covers, starting today. */
export function resyncWindow(today: string): { from: string; to: string } {
  return { from: today, to: addDays(today, RESYNC_DAYS - 1) };
}
