import { describe, expect, it } from "vitest";
import { PostgresDatabase } from "../../db/postgres.ts";
import { ChannelManagerAccessError } from "./errors.ts";
import type { ChannelManagerActor } from "./types.ts";
import { InMemoryChannexClient } from "./channex-client.ts";
import { enumerateDates } from "./availability.ts";
import {
  buildAriUpsert,
  buildCalendarDays,
  createManualBlock,
  deleteManualBlock,
  getPropertyCalendar,
  updateAriDays,
  updateManualBlock,
} from "./calendar.ts";

const admin: ChannelManagerActor = { userId: 1, username: "ad", role: "admin", via: "web" };
const frontdeskActor: ChannelManagerActor = { userId: 2, username: "fd", role: "frontdesk", via: "web" };
const cleaner: ChannelManagerActor = { userId: 3, username: "cl", role: "cleaner", via: "web" };

type QueryCall = { text: string; values?: unknown[] };

function makeDb(handler: (text: string, values?: unknown[]) => unknown) {
  const calls: QueryCall[] = [];
  const run = async (text: string, values?: unknown[]): Promise<{ rows: unknown[] }> => {
    calls.push({ text, values });
    const result = handler(text, values);
    return { rows: Array.isArray(result) ? result : [] };
  };
  const db = new PostgresDatabase("postgres://localhost:5432/postgres");
  (db as unknown as { query: unknown }).query = run;
  (db as unknown as { transaction: unknown }).transaction = async (work: (c: unknown) => Promise<unknown>) => work({ query: run });
  return { db, calls };
}

function propertyRow() {
  return {
    property_id: 1,
    name: "P1",
    currency: "AUD",
    timezone: "Australia/Sydney",
    base_rate: 150,
    default_min_stay: 1,
    connection_status: "connected",
  };
}

function bookingRow() {
  return { id: 1, guest_name: "Jane Doe", ota_name: "Booking.com", check_in_date: "2026-12-24", check_out_date: "2026-12-26" };
}

function blockRow() {
  return { id: 2, kind: "maintenance", label: "Works", start_date: "2026-12-26", end_date: "2026-12-28" };
}

function ariDayRow(date: string, rate: number, min_stay_arrival: number, stop_sell: boolean) {
  return { date, rate, min_stay_arrival, stop_sell };
}

// ---------------------------------------------------------------------------
// buildCalendarDays (pure)
// ---------------------------------------------------------------------------

describe("buildCalendarDays", () => {
  it("computes day state, availability, effective ARI, booking and block per date", () => {
    const stays = [{ id: 1, check_in_date: "2026-12-24", check_out_date: "2026-12-26", guest_name: "Jane Doe", ota_name: "Booking.com" }];
    const blocks = [{ id: 2, start_date: "2026-12-26", end_date: "2026-12-28", kind: "maintenance", label: "Works" }];
    const ariDays = [ariDayRow("2026-12-25", 240, 2, true)];
    const result = buildCalendarDays("2026-12-24", "2026-12-28", stays, blocks, ariDays, { base_rate: 150, default_min_stay: 1 });
    expect(result.bookings).toEqual([
      { id: 1, guest_name: "Jane Doe", ota_name: "Booking.com", check_in_date: "2026-12-24", check_out_date: "2026-12-26" },
    ]);
    expect(result.blocks).toEqual([{ id: 2, kind: "maintenance", label: "Works", start_date: "2026-12-26", end_date: "2026-12-28" }]);
    expect(result.days.map((day) => [day.date, day.state, day.availability])).toEqual([
      ["2026-12-24", "booked", 0],
      ["2026-12-25", "booked", 0],
      ["2026-12-26", "blocked", 0],
      ["2026-12-27", "blocked", 0],
      ["2026-12-28", "open", 1],
    ]);
    expect(result.days[0]?.booking).toMatchObject({ id: 1, guest_name: "Jane Doe" });
    expect(result.days[0]?.block).toBeNull();
    expect(result.days[2]).toMatchObject({ booking: null, block: { id: 2, kind: "maintenance", label: "Works" } });
    expect(result.days[1]).toMatchObject({ rate: "240.00", min_stay_arrival: 2, stop_sell: true });
    expect(result.days[0]).toMatchObject({ rate: "150.00", min_stay_arrival: 1, stop_sell: false });
  });

  it("carries the real block dates on the top-level blocks and day blocks", () => {
    const blocks = [{ id: 7, start_date: "2026-12-20", end_date: "2026-12-30", kind: "maintenance", label: "Works" }];
    const result = buildCalendarDays("2026-12-24", "2026-12-28", [], blocks, [], { base_rate: 150, default_min_stay: 1 });
    expect(result.blocks).toEqual([
      { id: 7, kind: "maintenance", label: "Works", start_date: "2026-12-20", end_date: "2026-12-30" },
    ]);
    expect(result.days[0]?.block).toMatchObject({
      id: 7,
      kind: "maintenance",
      label: "Works",
      start_date: "2026-12-20",
      end_date: "2026-12-30",
    });
  });
});

// ---------------------------------------------------------------------------
// getPropertyCalendar
// ---------------------------------------------------------------------------

function calendarDb(bookings: unknown[] = [], blocks: unknown[] = [], ariDays: unknown[] = []) {
  return makeDb((text) => {
    if (text.includes("FROM staycrew.properties p")) return [propertyRow()];
    if (text.includes("FROM staycrew.cm_bookings")) return bookings;
    if (text.includes("FROM staycrew.cm_blocks")) return blocks;
    if (text.includes("FROM staycrew.cm_ari_days")) return ariDays;
    return [];
  });
}

describe("getPropertyCalendar", () => {
  it("allows admin and frontdesk, refuses cleaner", async () => {
    const { db } = calendarDb();
    await expect(getPropertyCalendar(db, { propertyId: 1, from: "2026-12-24", to: "2026-12-26" }, cleaner)).rejects.toBeInstanceOf(ChannelManagerAccessError);
    await expect(getPropertyCalendar(db, { propertyId: 1, from: "2026-12-24", to: "2026-12-26" }, admin)).resolves.toBeDefined();
    await expect(getPropertyCalendar(db, { propertyId: 1, from: "2026-12-24", to: "2026-12-26" }, frontdeskActor)).resolves.toBeDefined();
  });

  it("rejects an invalid range", async () => {
    const { db } = calendarDb();
    await expect(getPropertyCalendar(db, { propertyId: 1, from: "2026-12-26", to: "2026-12-24" }, admin)).rejects.toMatchObject({ code: "invalid_input", status: 400 });
  });

  it("throws property_not_found for an unknown property", async () => {
    const { db } = makeDb(() => []);
    await expect(getPropertyCalendar(db, { propertyId: 999, from: "2026-12-24", to: "2026-12-26" }, admin)).rejects.toMatchObject({ code: "property_not_found", status: 404 });
  });

  it("builds days, bookings and blocks from the database", async () => {
    const { db } = calendarDb([bookingRow()], [blockRow()], [{ ari_date: "2026-12-25", rate: 240, min_stay_arrival: 2, stop_sell: true }]);
    const view = await getPropertyCalendar(db, { propertyId: 1, from: "2026-12-24", to: "2026-12-26" }, admin);
    expect(view.property).toMatchObject({ property_id: 1, name: "P1", connection_status: "connected" });
    expect(view.bookings).toEqual([
      { id: 1, guest_name: "Jane Doe", ota_name: "Booking.com", check_in_date: "2026-12-24", check_out_date: "2026-12-26" },
    ]);
    expect(view.blocks).toEqual([{ id: 2, kind: "maintenance", label: "Works", start_date: "2026-12-26", end_date: "2026-12-28" }]);
    expect(view.days.map((day) => [day.date, day.state, day.availability])).toEqual([
      ["2026-12-24", "booked", 0],
      ["2026-12-25", "booked", 0],
      ["2026-12-26", "blocked", 0],
    ]);
    expect(view.days[0]?.booking).toMatchObject({ id: 1, guest_name: "Jane Doe" });
    expect(view.days[0]?.block).toBeNull();
    expect(view.days[2]?.block).toMatchObject({ id: 2, kind: "maintenance", label: "Works" });
    expect(view.days[1]).toMatchObject({ rate: "240.00", min_stay_arrival: 2, stop_sell: true });
    expect(view.days[2]).toMatchObject({ rate: "150.00", min_stay_arrival: 1, stop_sell: false });
  });
});

// ---------------------------------------------------------------------------
// createManualBlock
// ---------------------------------------------------------------------------

function blockDb(overrides: { booking?: unknown; block?: unknown } = {}) {
  return makeDb((text) => {
    if (text.includes("SELECT id FROM staycrew.properties")) return [{ id: 1 }];
    if (text.includes("INSERT INTO staycrew.cm_properties (property_id)")) return [];
    if (text.includes("SELECT connection_status FROM staycrew.cm_properties")) return [{ connection_status: "connected" }];
    if (text.includes("check_in_date < $2")) return overrides.booking ? [overrides.booking] : [];
    if (text.includes("start_date < $2")) return overrides.block ? [overrides.block] : [];
    if (text.includes("INSERT INTO staycrew.cm_blocks")) return [{ id: 5 }];
    if (text.includes("SET ari_sync_pending")) return [];
    if (text.includes("INSERT INTO staycrew.cm_events")) return [{ id: 1 }];
    if (text.includes("SELECT channex_property_id, channex_room_type_id FROM staycrew.cm_properties")) return [{ channex_property_id: "cx-1", channex_room_type_id: "rt-1" }];
    if (text.includes("FROM staycrew.cm_blocks WHERE property_id")) return [{ start_date: "2026-12-26", end_date: "2026-12-28" }];
    if (text.includes("SELECT ari_sync_pending, connection_status, last_error")) return [{ ari_sync_pending: false, connection_status: "connected", last_error: null }];
    if (text.includes("SELECT username, role FROM staycrew.users")) return [{ username: "ad", role: "admin" }];
    return [];
  });
}

const blockInput = { property_id: 1, start_date: "2026-12-26", end_date: "2026-12-28", kind: "maintenance", label: "Works", notes: null };

describe("createManualBlock", () => {
  it("refuses cleaner and rejects an invalid range", async () => {
    const { db } = blockDb();
    await expect(createManualBlock(db, null, blockInput, cleaner)).rejects.toBeInstanceOf(ChannelManagerAccessError);
    await expect(createManualBlock(db, null, { ...blockInput, end_date: "2026-12-26" }, admin)).rejects.toMatchObject({ code: "invalid_input", status: 400 });
  });

  it("rejects a block overlapping a confirmed booking with booking details", async () => {
    const { db } = blockDb({ booking: { id: 9, guest_name: "Jane Doe", check_in_date: "2026-12-27", check_out_date: "2026-12-30" } });
    await expect(createManualBlock(db, null, blockInput, admin)).rejects.toMatchObject({
      code: "booking_conflict",
      status: 409,
      details: { booking: { id: 9, guest_name: "Jane Doe", check_in_date: "2026-12-27", check_out_date: "2026-12-30" } },
    });
  });

  it("rejects a block overlapping another block", async () => {
    const { db } = blockDb({ block: { id: 3 } });
    await expect(createManualBlock(db, null, blockInput, admin)).rejects.toMatchObject({ code: "block_conflict", status: 409 });
  });

  it("creates the block and pushes availability for nights 26 and 27 (AC-09)", async () => {
    const { db } = blockDb();
    const client = new InMemoryChannexClient();
    const result = await createManualBlock(db, client, blockInput, admin);
    expect(result).toEqual({ block_id: 5, sync_pending: false });
    const pushes = client.callsTo("pushAvailability");
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.args).toEqual([
      { date_from: "2026-12-26", date_to: "2026-12-27", availability: 0, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// updateManualBlock / deleteManualBlock
// ---------------------------------------------------------------------------

describe("updateManualBlock and deleteManualBlock", () => {
  it("throw block_not_found for an unknown block", async () => {
    const { db } = makeDb(() => []);
    await expect(updateManualBlock(db, null, 999, { start_date: "2026-12-26", end_date: "2026-12-28", kind: "other", label: "", notes: null }, admin)).rejects.toMatchObject({ code: "block_not_found", status: 404 });
    await expect(deleteManualBlock(db, null, 999, admin)).rejects.toMatchObject({ code: "block_not_found", status: 404 });
  });
});

// ---------------------------------------------------------------------------
// updateAriDays
// ---------------------------------------------------------------------------

function ariDb() {
  const dates = enumerateDates("2026-12-24", "2026-12-31");
  return makeDb((text) => {
    if (text.includes("SELECT id FROM staycrew.properties")) return [{ id: 1 }];
    if (text.includes("INSERT INTO staycrew.cm_properties (property_id)")) return [];
    if (text.includes("SELECT base_rate, default_min_stay, connection_status, channex_property_id, channex_rate_plan_id")) {
      return [{ base_rate: 150, default_min_stay: 1, connection_status: "connected", channex_property_id: "cx-1", channex_rate_plan_id: "rp-1" }];
    }
    if (text.includes("INSERT INTO staycrew.cm_ari_days")) return [];
    if (text.includes("SET ari_sync_pending")) return [];
    if (text.includes("INSERT INTO staycrew.cm_events")) return [{ id: 1 }];
    if (text.includes("FROM staycrew.cm_ari_days")) return dates.map((date) => ({ ari_date: date, rate: 240, min_stay_arrival: 2, stop_sell: false }));
    if (text.includes("SELECT ari_sync_pending, connection_status, last_error")) return [{ ari_sync_pending: false, connection_status: "connected", last_error: null }];
    if (text.includes("SELECT username, role FROM staycrew.users")) return [{ username: "ad", role: "admin" }];
    return [];
  });
}

describe("updateAriDays", () => {
  it("refuses cleaner", async () => {
    const { db } = ariDb();
    await expect(updateAriDays(db, null, { property_id: 1, start_date: "2026-12-24", end_date: "2026-12-25", rate: 240 }, cleaner)).rejects.toBeInstanceOf(ChannelManagerAccessError);
  });

  it("pushes one batched restrictions payload and no availability push (AC-10)", async () => {
    const { db } = ariDb();
    const client = new InMemoryChannexClient();
    const result = await updateAriDays(db, client, {
      property_id: 1,
      start_date: "2026-12-24",
      end_date: "2026-12-31",
      rate: 240,
      min_stay_arrival: 2,
      stop_sell: false,
    }, admin);
    expect(result).toEqual({ updated_days: 8, sync_pending: false });
    const restrictionCalls = client.callsTo("pushRestrictions");
    expect(restrictionCalls).toHaveLength(1);
    expect(restrictionCalls[0]?.args).toEqual([
      { date_from: "2026-12-24", date_to: "2026-12-31", rate: "240.00", min_stay_arrival: 2, stop_sell: false, channex_property_id: "cx-1", channex_rate_plan_id: "rp-1" },
    ]);
    expect(client.callsTo("pushAvailability")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// buildAriUpsert (structural SQL-builder test)
// ---------------------------------------------------------------------------

describe("buildAriUpsert", () => {
  const dates = enumerateDates("2026-12-24", "2026-12-26");

  function checkStructure(sql: string, params: unknown[], expectedColumns: string[]) {
    const columnListMatch = sql.match(/INSERT INTO staycrew\.cm_ari_days \(([^)]*)\)/);
    expect(columnListMatch).not.toBeNull();
    const columns = columnListMatch![1].split(",").map((column) => column.trim());
    expect(columns).toEqual(expectedColumns);
    const valuesPart = sql.slice(sql.indexOf("VALUES ") + "VALUES ".length, sql.indexOf("ON CONFLICT"));
    const tuples = valuesPart.split("), ").map((tuple) => tuple.replace(/^\(/, "").replace(/\)$/, ""));
    expect(tuples).toHaveLength(dates.length);
    for (const tuple of tuples) {
      expect(tuple.split(",")).toHaveLength(columns.length);
    }
    for (let n = 1; n <= params.length; n++) {
      expect(sql).toContain(`$${n}`);
    }
    const placeholderNumbers = [...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
    expect(params.length).toBe(Math.max(...placeholderNumbers));
  }

  it("builds one complete tuple per date with only rate supplied", () => {
    const { sql, params } = buildAriUpsert(
      { property_id: 1, start_date: "2026-12-24", end_date: "2026-12-26", rate: 240 },
      dates,
      9,
    );
    checkStructure(sql, params, ["property_id", "ari_date", "rate", "updated_by", "updated_at"]);
  });

  it("builds one complete tuple per date with rate, min_stay_arrival and stop_sell supplied", () => {
    const { sql, params } = buildAriUpsert(
      { property_id: 1, start_date: "2026-12-24", end_date: "2026-12-26", rate: 240, min_stay_arrival: 2, stop_sell: true },
      dates,
      9,
    );
    checkStructure(sql, params, ["property_id", "ari_date", "rate", "min_stay_arrival", "stop_sell", "updated_by", "updated_at"]);
  });
});
