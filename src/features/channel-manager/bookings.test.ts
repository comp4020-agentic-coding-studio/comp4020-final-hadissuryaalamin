import { describe, expect, it } from "vitest";
import { PostgresDatabase } from "../../db/postgres.ts";
import { ChannelManagerAccessError } from "./errors.ts";
import type { BookingRevision } from "./channex-client.ts";
import { InMemoryChannexClient } from "./channex-client.ts";
import type { BookingRecord } from "./bookings.ts";
import {
  authorizeSyncActor,
  buildBookingListQuery,
  getBookingDetail,
  listBookings,
  mergeRevisionIntoBooking,
  syncBookingRevisions,
} from "./bookings.ts";
import { parseInput, bookingsQuerySchema, type ChannelManagerActor } from "./types.ts";

const admin: ChannelManagerActor = { userId: 1, username: "ad", role: "admin", via: "web" };
const frontdeskActor: ChannelManagerActor = { userId: 2, username: "fd", role: "frontdesk", via: "web" };
const cleaner: ChannelManagerActor = { userId: 3, username: "cl", role: "cleaner", via: "web" };
const systemActor: ChannelManagerActor = { userId: null, username: "system", role: "system", via: "webhook" };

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

function makeRevision(overrides: Partial<BookingRevision> = {}): BookingRevision {
  return {
    revision_id: "r-1",
    booking_id: "b-1",
    channex_property_id: "cx-1",
    status: "new",
    ota_name: "Booking.com",
    ota_reservation_code: "RES-1",
    check_in_date: "2026-12-20",
    check_out_date: "2026-12-23",
    arrival_hour: "15:00",
    guest_name: "Jane Doe",
    guest_email: "jane@example.com",
    guest_phone: "+61 400 000 0000",
    adults: 2,
    children: 0,
    total_amount: 450,
    currency: "AUD",
    nightly_rates: [{ date: "2026-12-20", amount: 150 }],
    notes: "Window seat",
    revision_updated_at: "2026-12-15T09:00:00Z",
    ...overrides,
  };
}

function makeExisting(overrides: Partial<BookingRecord> = {}): BookingRecord {
  return {
    property_id: 1,
    channex_booking_id: "b-1",
    latest_revision_id: "r-0",
    seen_revision_ids: [],
    ota_name: "Booking.com",
    ota_reservation_code: null,
    status: "confirmed",
    last_revision_type: "new",
    check_in_date: "2026-12-20",
    check_out_date: "2026-12-23",
    arrival_hour: null,
    guest_name: "Jane Doe",
    guest_email: "jane@example.com",
    guest_phone: "+61 400 000 0000",
    adults: 2,
    children: 0,
    total_amount: 450,
    currency: "AUD",
    nightly_rates: [],
    notes: "Window seat",
    has_conflict: false,
    revision_updated_at: "2026-12-14T00:00:00Z",
    acked_at: null,
    ...overrides,
  };
}

function makeBookingRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    property_id: 1,
    channex_booking_id: "b-1",
    latest_revision_id: "r-0",
    seen_revision_ids: [],
    ota_name: "Booking.com",
    ota_reservation_code: null,
    status: "confirmed",
    last_revision_type: "new",
    check_in_date: "2026-12-20",
    check_out_date: "2026-12-23",
    arrival_hour: null,
    guest_name: "Jane Doe",
    guest_email: null,
    guest_phone: null,
    adults: 2,
    children: 0,
    total_amount: 450,
    currency: "AUD",
    nightly_rates: [],
    notes: null,
    has_conflict: false,
    revision_updated_at: "2026-12-14T00:00:00Z",
    acked_at: "2026-12-14T00:00:01Z",
    created_at: null,
    updated_at: null,
    ...overrides,
  };
}

function propertyRow() {
  return { property_id: 1, channex_property_id: "cx-1", channex_room_type_id: "rt-1" };
}

// A db fake for syncBookingRevisions: routes by query content only, never
// asserts on SQL text in the test expectations.
function makeSyncDb(allBookings: unknown[] = []) {
  return makeDb((text, values) => {
    if (text.includes("FROM staycrew.cm_properties WHERE channex_property_id")) {
      return values?.[0] === "cx-1" ? [propertyRow()] : [];
    }
    if (text.includes("SELECT channex_property_id, channex_room_type_id FROM staycrew.cm_properties WHERE property_id")) return [propertyRow()];
    if (text.includes("AND status = 'confirmed'")) return allBookings.filter((row) => (row as { status: string }).status === "confirmed");
    if (text.includes("WHERE property_id = $1")) return allBookings;
    if (text.includes("WHERE channex_booking_id = $1")) return [];
    if (text.includes("FROM staycrew.cm_blocks")) return [];
    if (text.includes("INSERT INTO staycrew.cm_bookings")) return [{ id: 1 }];
    if (text.includes("INSERT INTO staycrew.cm_events")) return [{ id: 1 }];
    if (text.includes("SET ari_sync_pending")) return [];
    if (text.includes("SELECT username, role FROM staycrew.users")) return [{ username: "ad", role: "admin" }];
    return [];
  });
}

describe("mergeRevisionIntoBooking", () => {
  it("creates a new booking record from a revision", () => {
    const revision = makeRevision();
    const merged = mergeRevisionIntoBooking(null, revision);
    expect(merged).not.toBeNull();
    expect(merged!.status).toBe("confirmed");
    expect(merged!.last_revision_type).toBe("new");
    expect(merged!.seen_revision_ids).toEqual([revision.revision_id]);
    expect(merged!.check_in_date).toBe("2026-12-20");
    expect(merged!.ota_name).toBe("Booking.com");
    expect(merged!.total_amount).toBe(450);
  });

  it("is idempotent for a revision id already seen", () => {
    const revision = makeRevision();
    const existing = makeExisting();
    existing.seen_revision_ids = [revision.revision_id];
    expect(mergeRevisionIntoBooking(existing, revision)).toBe(existing);
  });

  it("returns null for an out-of-order revision", () => {
    const revision = makeRevision({ revision_updated_at: "2026-12-15T09:00:00Z" });
    const existing = makeExisting({ revision_updated_at: "2026-12-16T00:00:00Z" });
    expect(mergeRevisionIntoBooking(existing, revision)).toBeNull();
  });

  it("keeps stored PII when the revision masks it", () => {
    const revision = makeRevision({ guest_email: "***", guest_phone: null, notes: "***" });
    const merged = mergeRevisionIntoBooking(makeExisting(), revision);
    expect(merged!.guest_email).toBe("jane@example.com");
    expect(merged!.guest_phone).toBe("+61 400 000 0000");
    expect(merged!.notes).toBe("Window seat");
  });

  it("resets acked_at when a second revision merges", () => {
    const revision = makeRevision();
    const existing = makeExisting({ acked_at: "2026-12-14T00:00:01Z" });
    const merged = mergeRevisionIntoBooking(existing, revision);
    expect(merged).not.toBeNull();
    expect(merged!.acked_at).toBeNull();
    expect(merged!.seen_revision_ids).toContain(revision.revision_id);
  });
});

describe("buildBookingListQuery", () => {
  it("numbers placeholders in order for propertyId, q and conflictOnly", () => {
    const parsed = parseInput(bookingsQuerySchema, { propertyId: 1, q: "jo", conflictOnly: true });
    const { sql, params } = buildBookingListQuery(parsed);
    const nums = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    const distinct: number[] = [];
    for (const n of nums) if (!distinct.includes(n)) distinct.push(n);
    expect(distinct).toEqual([1, 2]);
    expect(params.length).toBe(distinct.length);
    for (let i = 0; i < distinct.length; i++) {
      expect(params[distinct[i] - 1]).toBeDefined();
    }
  });
});

describe("authorizeSyncActor", () => {
  it("allows admin, frontdesk and system actors", () => {
    expect(() => authorizeSyncActor(admin)).not.toThrow();
    expect(() => authorizeSyncActor(frontdeskActor)).not.toThrow();
    expect(() => authorizeSyncActor(systemActor)).not.toThrow();
  });

  it("refuses every other role", () => {
    expect(() => authorizeSyncActor(cleaner)).toThrow(ChannelManagerAccessError);
  });
});

describe("listBookings and getBookingDetail authorization and validation", () => {
  it("refuses cleaner", async () => {
    const { db } = makeDb(() => []);
    await expect(listBookings(db, {}, cleaner)).rejects.toBeInstanceOf(ChannelManagerAccessError);
    await expect(getBookingDetail(db, 1, cleaner)).rejects.toBeInstanceOf(ChannelManagerAccessError);
  });

  it("rejects an invalid window", async () => {
    const { db } = makeDb(() => []);
    await expect(listBookings(db, { window: "bogus" }, admin)).rejects.toMatchObject({ code: "invalid_input", status: 400 });
  });

  it("throws booking_not_found for an unknown id", async () => {
    const { db } = makeDb(() => []);
    await expect(getBookingDetail(db, 999, admin)).rejects.toMatchObject({ code: "booking_not_found", status: 404 });
  });
});

describe("syncBookingRevisions", () => {
  it("processes a new revision, acks after commit and pushes availability once", async () => {
    const client = new InMemoryChannexClient();
    client.queueRevision(makeRevision());
    const { db } = makeSyncDb();
    const result = await syncBookingRevisions(db, client, admin);
    expect(result).toEqual({ processed: 1, acked: 1, ignored: 0, conflicts: 0, pending_retried: 0 });
    expect(client.acked).toContain("r-1");
    const pushCalls = client.callsTo("pushAvailability");
    expect(pushCalls.length).toBe(1);
    const methods = client.calls.map((call) => call.method);
    expect(methods.indexOf("ackRevision")).toBeLessThan(methods.indexOf("pushAvailability"));
  });

  it("ignores a revision for an unknown property without acking", async () => {
    const client = new InMemoryChannexClient();
    client.queueRevision(makeRevision({ channex_property_id: "cx-unknown" }));
    const { db } = makeSyncDb();
    const result = await syncBookingRevisions(db, client, admin);
    expect(result).toEqual({ processed: 0, acked: 0, ignored: 1, conflicts: 0, pending_retried: 0 });
    expect(client.acked).toEqual([]);
    expect(client.callsTo("pushAvailability").length).toBe(0);
  });

  it("flags a conflicting booking", async () => {
    const client = new InMemoryChannexClient();
    client.queueRevision(makeRevision({ booking_id: "b-2", check_in_date: "2026-12-21", check_out_date: "2026-12-24" }));
    const { db } = makeSyncDb([makeBookingRow()]);
    const result = await syncBookingRevisions(db, client, admin);
    expect(result.processed).toBe(1);
    expect(result.conflicts).toBe(1);
    expect(client.acked).toContain("r-1");
  });
});
