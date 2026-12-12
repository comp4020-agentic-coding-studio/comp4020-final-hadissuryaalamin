// Pure Sydney date and due-item rules (task T07, design §6). A count keeps the
// date it was started on; every function here takes that local `YYYY-MM-DD`
// date rather than reading the clock. Callers read STOCKTAKE_TIME_ZONE once
// when they create a count.

import type { Frequency } from "./types.ts";

export const STOCKTAKE_TIME_ZONE = "Australia/Sydney";

/** "No supplier" uses Monday and Thursday as its order days (design §6). */
export const NO_SUPPLIER_ORDER_DAYS = [1, 4] as const;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The current local date in the configured time zone. Defaults to
 * Australia/Sydney and can be overridden for a deployed setting. */
export function stocktakeDate(
  now: Date = new Date(),
  timeZone: string = process.env.STOCKTAKE_TIME_ZONE || STOCKTAKE_TIME_ZONE,
): string {
  const parts = formatterFor(timeZone).formatToParts(now);
  const part = (type: string) => parts.find((value) => value.type === type)?.value;
  const year = part("year");
  const month = part("month");
  const day = part("day");
  if (!year || !month || !day) throw new RangeError("Could not resolve the Stocktake local date");
  return `${year}-${month}-${day}`;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDate(date: string): Date {
  const match = DATE_PATTERN.exec(date);
  if (!match) throw new RangeError(`Invalid local date: ${date}`);
  const value = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (value.toISOString().slice(0, 10) !== date) throw new RangeError(`Invalid local date: ${date}`);
  return value;
}

function formatDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  if (!Number.isInteger(days)) throw new RangeError("Day offset must be a whole number");
  const value = parseDate(date);
  value.setUTCDate(value.getUTCDate() + days);
  return formatDate(value);
}

/** ISO weekday: 1 is Monday and 7 is Sunday. */
export function isoWeekday(date: string): number {
  const weekday = parseDate(date).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

export function firstMondayOfMonth(date: string): string {
  const value = parseDate(date);
  const first = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), 1));
  const weekday = first.getUTCDay() === 0 ? 7 : first.getUTCDay();
  return addDays(formatDate(first), (1 - weekday + 7) % 7);
}

export function isFirstMonday(date: string): boolean {
  const value = parseDate(date);
  return isoWeekday(date) === 1 && value.getUTCDate() <= 7;
}

/** The latest scheduled date for this frequency on or before `date`. An
 * overdue item therefore keeps its old scheduled date. */
export function scheduledDate(frequency: Frequency, date: string): string {
  switch (frequency) {
    case "daily":
      return date;
    case "twice_weekly": {
      for (let offset = 0; offset < 7; offset++) {
        const candidate = addDays(date, -offset);
        if (isoWeekday(candidate) === 1 || isoWeekday(candidate) === 4) return candidate;
      }
      throw new RangeError("Could not find a Monday or Thursday");
    }
    case "weekly":
      return addDays(date, 1 - isoWeekday(date));
    case "monthly": {
      const current = firstMondayOfMonth(date);
      if (current <= date) return current;
      const value = parseDate(date);
      return firstMondayOfMonth(formatDate(new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() - 1, 1))));
    }
  }
}

function resolvedOrderDays(orderDays: readonly number[] | null): readonly number[] {
  return orderDays ?? NO_SUPPLIER_ORDER_DAYS;
}

/** Whether the count date is an order day for the effective supplier. `null`
 * means No supplier, which orders on Monday and Thursday. */
export function isOrderDay(orderDays: readonly number[] | null, date: string): boolean {
  return resolvedOrderDays(orderDays).includes(isoWeekday(date));
}

/** The first order date after `date`, or on it when `includeToday` is set. */
export function nextOrderDay(
  orderDays: readonly number[] | null,
  date: string,
  includeToday = false,
): string {
  for (let offset = includeToday ? 0 : 1; offset <= 7; offset++) {
    const candidate = addDays(date, offset);
    if (isOrderDay(orderDays, candidate)) return candidate;
  }
  throw new RangeError("At least one order day is required");
}

/** Weekend cover applies only on the effective supplier's cover day. */
export function coverPctForDate(
  supplier: { cover_day: number | null; cover_pct: number } | null,
  date: string,
): number {
  if (!supplier || supplier.cover_day === null) return 0;
  return isoWeekday(date) === supplier.cover_day ? supplier.cover_pct : 0;
}

export type DueReason = "scheduled" | "follow_up";
export type DueState = { due: boolean; reason: DueReason | null };

export type DueCandidate = {
  item_id: number;
  active: boolean;
  count_frequency: Frequency;
  follow_up_since: string | null;
  /** Effective supplier order days; null means No supplier (Monday/Thursday). */
  order_days: readonly number[] | null;
  /** Latest submitted count date that included this item, or null if never. */
  last_counted_on: string | null;
};

/** A scheduled miss or an unpaid follow-up on an order day makes an item due.
 * An overdue item's reason is `scheduled` (contracts.md §9). */
export function dueState(item: DueCandidate, countDate: string): DueState {
  if (!item.active) return { due: false, reason: null };
  if (item.last_counted_on === null) return { due: true, reason: "scheduled" };

  if (item.last_counted_on < scheduledDate(item.count_frequency, countDate)) {
    return { due: true, reason: "scheduled" };
  }
  if (
    item.follow_up_since !== null &&
    item.follow_up_since <= countDate &&
    isOrderDay(item.order_days, countDate)
  ) {
    return { due: true, reason: "follow_up" };
  }
  return { due: false, reason: null };
}

export function dueItems(
  items: readonly DueCandidate[],
  countDate: string,
): { item_id: number; due_reason: DueReason }[] {
  const due: { item_id: number; due_reason: DueReason }[] = [];
  for (const item of items) {
    const state = dueState(item, countDate);
    if (state.due && state.reason) due.push({ item_id: item.item_id, due_reason: state.reason });
  }
  return due;
}

/** Submission clears follow-up on an order day only when the flag was set on
 * or before the count date. A later-dated flag answers something that changed
 * after the count started and is kept. */
export function followUpAfterCount(
  followUpSince: string | null,
  countDate: string,
  countDateIsOrderDay: boolean,
): string | null {
  if (followUpSince === null) return null;
  if (!countDateIsOrderDay) return followUpSince;
  return followUpSince > countDate ? followUpSince : null;
}
