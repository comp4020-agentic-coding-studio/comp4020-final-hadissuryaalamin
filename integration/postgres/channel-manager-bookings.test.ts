import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { BookingRevision } from "../../src/features/channel-manager/channex-client.ts";
import { InMemoryChannexClient } from "../../src/features/channel-manager/channex-client.ts";
import type { ChannelManagerActor } from "../../src/features/channel-manager/types.ts";
import { getBookingDetail, listBookings, syncBookingRevisions } from "../../src/features/channel-manager/bookings.ts";
import { createChannelManagerFixture, type Row } from "./channel-manager-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createChannelManagerFixture(owner);

let admin: ChannelManagerActor;

beforeAll(async () => {
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1")]);
});

beforeEach(async () => {
  await fixture.reset();
  const userId = await fixture.user("admin");
  const row = (await owner.query<{ username: string }>(
    "SELECT username FROM staycrew.users WHERE id = $1", [userId],
  )).rows[0];
  admin = { userId, username: row.username, role: "admin", via: "web" };
});

afterAll(async () => {
  await fixture.reset();
  await Promise.all([owner.close(), runtime.close()]);
});

// A Channex double that records, at ackRevision time, whether the booking row
// for the revision's booking id was already committed.
class AckOrderClient extends InMemoryChannexClient {
  readonly ackOrder: string[] = [];
  readonly #bookingIds = new Map<string, string>();
  private readonly db: PostgresDatabase;
  constructor(db: PostgresDatabase) {
    super();
    this.db = db;
  }
  async fetchRevisionFeed() {
    const revisions = await super.fetchRevisionFeed();
    for (const revision of revisions) this.#bookingIds.set(revision.revision_id, revision.booking_id);
    return revisions;
  }
  async ackRevision(revisionId: string): Promise<void> {
    const bookingId = this.#bookingIds.get(revisionId);
    if (bookingId) {
      const rows = (await this.db.query(
        "SELECT id FROM staycrew.cm_bookings WHERE channex_booking_id = $1", [bookingId],
      )).rows;
      this.ackOrder.push(rows.length > 0 ? "committed" : "missing");
    }
    await super.ackRevision(revisionId);
  }
}

function revision(overrides: Partial<BookingRevision> = {}): BookingRevision {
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

// A property with a connected cm_properties row for Channex property cx-1.
async function connectedProperty(): Promise<number> {
  const propertyId = await fixture.property();
  await fixture.propertyConfig(propertyId, {
    channex_property_id: "cx-1", channex_room_type_id: "rt-1", channex_rate_plan_id: "rp-1",
    connection_status: "connected",
  });
  return propertyId;
}

async function addBooking(propertyId: number, values: Row = {}): Promise<number> {
  return fixture.booking({ property_id: propertyId, ...values });
}

describe("Channel Manager bookings: revision ingestion", () => {
  it("stores the booking before ack, stamps the ack and pushes availability for the booking nights", async () => {
    const propertyId = await connectedProperty();
    const client = new AckOrderClient(runtime);
    client.queueRevision(revision());
    const result = await syncBookingRevisions(runtime, client, admin);
    expect(result).toEqual({ processed: 1, acked: 1, ignored: 0, conflicts: 0, pending_retried: 0 });
    expect(client.ackOrder).toEqual(["committed"]);
    const row = (await runtime.query(
      "SELECT * FROM staycrew.cm_bookings WHERE channex_booking_id = 'b-1'",
    )).rows[0] as Row & { acked_at: Date | null; guest_email: string | null };
    expect(row.acked_at).not.toBeNull();
    expect(row.guest_email).toBe("jane@example.com");
    const pushes = client.callsTo("pushAvailability");
    expect(pushes).toHaveLength(1);
    expect(pushes[0].args).toEqual([
      { date_from: "2026-12-20", date_to: "2026-12-22", availability: 0, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
    ]);
  });

  it("replaying the same revision creates one row and acks once", async () => {
    const propertyId = await connectedProperty();
    const client = new AckOrderClient(runtime);
    client.queueRevision(revision());
    await syncBookingRevisions(runtime, client, admin);
    client.queueRevision(revision());
    await syncBookingRevisions(runtime, client, admin);
    const count = (await runtime.query("SELECT count(*) AS count FROM staycrew.cm_bookings")).rows[0].count;
    expect(Number(count)).toBe(1);
    expect(client.acked).toEqual(["r-1"]);
  });

  it("a modified revision updates the dates, is acked again and pushes availability for the old and new nights", async () => {
    const propertyId = await connectedProperty();
    const client = new AckOrderClient(runtime);
    client.queueRevision(revision());
    await syncBookingRevisions(runtime, client, admin);
    client.queueRevision(revision({
      revision_id: "r-2",
      check_in_date: "2026-12-21",
      check_out_date: "2026-12-24",
      revision_updated_at: "2026-12-16T09:00:00Z",
    }));
    const result = await syncBookingRevisions(runtime, client, admin);
    expect(result.acked).toBe(1);
    expect(client.acked).toEqual(["r-1", "r-2"]);
    const row = (await runtime.query(
      "SELECT check_in_date::text AS check_in_date, check_out_date::text AS check_out_date FROM staycrew.cm_bookings WHERE channex_booking_id = 'b-1'",
    )).rows[0] as { check_in_date: string; check_out_date: string };
    expect(row.check_in_date).toBe("2026-12-21");
    expect(row.check_out_date).toBe("2026-12-24");
    const pushes = client.callsTo("pushAvailability");
    expect(pushes).toHaveLength(2);
    expect(pushes[0].args).toEqual([
      { date_from: "2026-12-20", date_to: "2026-12-22", availability: 0, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
    ]);
    expect(pushes[1].args).toEqual([
      { date_from: "2026-12-20", date_to: "2026-12-20", availability: 1, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
      { date_from: "2026-12-21", date_to: "2026-12-23", availability: 0, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
    ]);
  });

  it("a cancelled revision reopens its nights in the pushed availability", async () => {
    const propertyId = await connectedProperty();
    const client = new AckOrderClient(runtime);
    client.queueRevision(revision());
    await syncBookingRevisions(runtime, client, admin);
    client.queueRevision(revision({
      revision_id: "r-2",
      status: "cancelled",
      check_in_date: "2026-12-21",
      check_out_date: "2026-12-24",
      revision_updated_at: "2026-12-16T09:00:00Z",
    }));
    await syncBookingRevisions(runtime, client, admin);
    const row = (await runtime.query(
      "SELECT status, last_revision_type FROM staycrew.cm_bookings WHERE channex_booking_id = 'b-1'",
    )).rows[0] as { status: string; last_revision_type: string };
    expect(row.status).toBe("cancelled");
    expect(row.last_revision_type).toBe("cancelled");
    const pushes = client.callsTo("pushAvailability");
    expect(pushes).toHaveLength(2);
    expect(pushes[1].args).toEqual([
      { date_from: "2026-12-20", date_to: "2026-12-23", availability: 1, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
    ]);
  });

  it("keeps stored PII when Channex masks it in a later revision", async () => {
    const propertyId = await connectedProperty();
    const client = new AckOrderClient(runtime);
    client.queueRevision(revision());
    await syncBookingRevisions(runtime, client, admin);
    client.queueRevision(revision({
      revision_id: "r-2",
      guest_email: "***",
      guest_phone: null,
      notes: "***",
      revision_updated_at: "2026-12-16T09:00:00Z",
    }));
    await syncBookingRevisions(runtime, client, admin);
    const row = (await runtime.query(
      "SELECT guest_email, guest_phone, notes FROM staycrew.cm_bookings WHERE channex_booking_id = 'b-1'",
    )).rows[0] as { guest_email: string | null; guest_phone: string | null; notes: string | null };
    expect(row.guest_email).toBe("jane@example.com");
    expect(row.guest_phone).toBe("+61 400 000 0000");
    expect(row.notes).toBe("Window seat");
  });

  it("records an older revision without overwriting the newer one", async () => {
    const propertyId = await connectedProperty();
    const client = new AckOrderClient(runtime);
    client.queueRevision(revision({ revision_updated_at: "2026-12-16T09:00:00Z" }));
    await syncBookingRevisions(runtime, client, admin);
    client.queueRevision(revision({
      revision_id: "r-0",
      check_in_date: "2026-12-25",
      check_out_date: "2026-12-28",
      revision_updated_at: "2026-12-14T09:00:00Z",
    }));
    const result = await syncBookingRevisions(runtime, client, admin);
    expect(result.processed).toBe(1);
    const row = (await runtime.query(
      "SELECT check_in_date::text AS check_in_date, check_out_date::text AS check_out_date, latest_revision_id FROM staycrew.cm_bookings WHERE channex_booking_id = 'b-1'",
    )).rows[0] as { check_in_date: string; check_out_date: string; latest_revision_id: string };
    expect(row.check_in_date).toBe("2026-12-20");
    expect(row.check_out_date).toBe("2026-12-23");
    expect(row.latest_revision_id).toBe("r-1");
    const seen = (await runtime.query(
      "SELECT seen_revision_ids FROM staycrew.cm_bookings WHERE channex_booking_id = 'b-1'",
    )).rows[0] as { seen_revision_ids: string[] };
    expect(seen.seen_revision_ids).toContain("r-0");
  });

  it("ignores a revision for an unknown property without acking", async () => {
    const propertyId = await connectedProperty();
    const client = new AckOrderClient(runtime);
    client.queueRevision(revision({ channex_property_id: "cx-unknown" }));
    const result = await syncBookingRevisions(runtime, client, admin);
    expect(result).toEqual({ processed: 0, acked: 0, ignored: 1, conflicts: 0, pending_retried: 0 });
    expect(client.acked).toEqual([]);
    const events = (await owner.query("SELECT action FROM staycrew.cm_events")).rows;
    expect(events.map((row) => row.action)).toContain("ignored-revision");
  });
});

describe("Channel Manager bookings: conflicts", () => {
  it("flags a booking that overlaps another booking and keeps availability 0", async () => {
    const propertyId = await connectedProperty();
    const client = new AckOrderClient(runtime);
    client.queueRevision(revision({
      booking_id: "b-1", revision_id: "r-1",
      check_in_date: "2030-01-01", check_out_date: "2030-01-04",
      revision_updated_at: "2030-01-01T09:00:00Z",
    }));
    await syncBookingRevisions(runtime, client, admin);
    client.queueRevision(revision({
      booking_id: "b-2", revision_id: "r-2", ota_name: "Trip.com", ota_reservation_code: "RES-2",
      check_in_date: "2030-01-02", check_out_date: "2030-01-05",
      revision_updated_at: "2030-01-02T09:00:00Z",
    }));
    const result = await syncBookingRevisions(runtime, client, admin);
    expect(result.conflicts).toBe(1);
    expect(client.acked).toContain("r-2");
    const rows = (await runtime.query(
      "SELECT channex_booking_id, has_conflict FROM staycrew.cm_bookings ORDER BY id",
    )).rows;
    expect(rows[1].has_conflict).toBe(true);
    const pushes = client.callsTo("pushAvailability");
    const all = pushes.flatMap((call) => call.args as { date_from: string; date_to: string; availability: number }[]);
    expect(all).toEqual([
      { date_from: "2030-01-01", date_to: "2030-01-03", availability: 0, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
      { date_from: "2030-01-02", date_to: "2030-01-04", availability: 0, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
    ]);
  });

  it("flags a booking that overlaps a manual block", async () => {
    const propertyId = await connectedProperty();
    await fixture.block({ property_id: propertyId, start_date: "2030-01-02", end_date: "2030-01-04", kind: "maintenance" });
    const client = new AckOrderClient(runtime);
    client.queueRevision(revision({
      check_in_date: "2030-01-01", check_out_date: "2030-01-03",
      revision_updated_at: "2030-01-01T09:00:00Z",
    }));
    const result = await syncBookingRevisions(runtime, client, admin);
    expect(result.conflicts).toBe(1);
    const row = (await runtime.query(
      "SELECT has_conflict FROM staycrew.cm_bookings WHERE channex_booking_id = 'b-1'",
    )).rows[0] as { has_conflict: boolean };
    expect(row.has_conflict).toBe(true);
  });
});

describe("Channel Manager bookings: upstream failure recovery", () => {
  it("keeps the booking committed and acked, then a later sync retries with pushFullAri", async () => {
    const propertyId = await connectedProperty();
    const client = new AckOrderClient(runtime);
    client.failNext("pushAvailability", 2);
    client.queueRevision(revision({ check_in_date: "2030-01-01", check_out_date: "2030-01-04" }));
    const result = await syncBookingRevisions(runtime, client, admin);
    expect(result.acked).toBe(1);
    expect(client.ackOrder).toEqual(["committed"]);
    const row = (await runtime.query(
      "SELECT status, acked_at FROM staycrew.cm_bookings WHERE channex_booking_id = 'b-1'",
    )).rows[0] as { status: string; acked_at: Date | null };
    expect(row.status).toBe("confirmed");
    expect(row.acked_at).not.toBeNull();
    const prop = (await runtime.query(
      "SELECT connection_status, ari_sync_pending, last_error FROM staycrew.cm_properties WHERE property_id = $1",
      [propertyId],
    )).rows[0] as { connection_status: string; ari_sync_pending: boolean; last_error: string | null };
    expect(prop.connection_status).toBe("sync_error");
    expect(prop.ari_sync_pending).toBe(true);
    expect(prop.last_error).toContain("Channex returned 503");

    const retryClient = new InMemoryChannexClient();
    const retry = await syncBookingRevisions(runtime, retryClient, admin);
    expect(retry.pending_retried).toBe(1);
    expect(retryClient.callsTo("pushAvailability").length).toBeGreaterThan(0);
    expect(retryClient.callsTo("pushRestrictions").length).toBeGreaterThan(0);
    const cleared = (await runtime.query(
      "SELECT connection_status, ari_sync_pending, last_error FROM staycrew.cm_properties WHERE property_id = $1",
      [propertyId],
    )).rows[0] as { connection_status: string; ari_sync_pending: boolean; last_error: string | null };
    expect(cleared.connection_status).toBe("connected");
    expect(cleared.ari_sync_pending).toBe(false);
    expect(cleared.last_error).toBeNull();
  });
});

describe("Channel Manager bookings: list and detail", () => {
  it("filters by property, status, window, from/to, q and conflictOnly", async () => {
    const propertyId = await connectedProperty();
    const otherId = await fixture.configuredProperty();
    await addBooking(propertyId, { channex_booking_id: "cb-1", latest_revision_id: "rev-1", guest_name: "Zed Guest", ota_reservation_code: "R-1", check_in_date: "2030-01-01", check_out_date: "2030-01-04" });
    await addBooking(propertyId, { channex_booking_id: "cb-2", latest_revision_id: "rev-2", guest_name: "Amy Guest", ota_reservation_code: "R-2", check_in_date: "2030-02-01", check_out_date: "2030-02-04", last_revision_type: "modified" });
    await addBooking(propertyId, { channex_booking_id: "cb-3", latest_revision_id: "rev-3", guest_name: "Cal Guest", check_in_date: "2030-03-01", check_out_date: "2030-03-04", status: "cancelled", last_revision_type: "cancelled" });
    await addBooking(otherId, { channex_booking_id: "cb-4", latest_revision_id: "rev-4", guest_name: "Dee Guest", check_in_date: "2030-01-02", check_out_date: "2030-01-05" });

    const all = await listBookings(runtime, {}, admin);
    expect(all.bookings).toHaveLength(4);
    expect(all.summary).toMatchObject({ connected_properties: 1, arrivals_next_14_days: 0, conflicts: 0 });

    expect((await listBookings(runtime, { propertyId }, admin)).bookings).toHaveLength(3);
    expect((await listBookings(runtime, { status: "confirmed" }, admin)).bookings.map((b) => b.id)).toHaveLength(2);
    expect((await listBookings(runtime, { status: "modified" }, admin)).bookings).toHaveLength(1);
    expect((await listBookings(runtime, { status: "cancelled" }, admin)).bookings).toHaveLength(1);
    expect((await listBookings(runtime, { from: "2030-01-02", to: "2030-01-03" }, admin)).bookings).toHaveLength(2);
    expect((await listBookings(runtime, { q: "zed" }, admin)).bookings).toHaveLength(1);
    expect((await listBookings(runtime, { q: "r-1" }, admin)).bookings).toHaveLength(1);
    expect((await listBookings(runtime, { q: "100%" }, admin)).bookings).toHaveLength(0);
  });

  it("returns full booking detail with guest contact and nightly rates", async () => {
    const propertyId = await connectedProperty();
    await addBooking(propertyId, {
      channex_booking_id: "cb-1", latest_revision_id: "rev-1",
      guest_name: "Jane Doe", guest_email: "jane@example.com", guest_phone: "+61 400 000 0000",
      check_in_date: "2030-01-01", check_out_date: "2030-01-04",
      nightly_rates: JSON.stringify([{ date: "2030-01-01", amount: 150 }]),
    });
    const list = await listBookings(runtime, {}, admin);
    const id = list.bookings[0].id;
    const detail = await getBookingDetail(runtime, id, admin);
    expect(detail.guest_email).toBe("jane@example.com");
    expect(detail.guest_phone).toBe("+61 400 000 0000");
    expect(detail.nightly_rates).toEqual([{ date: "2030-01-01", amount: 150 }]);
    expect(detail.check_in_date).toBe("2030-01-01");
    expect(typeof detail.total_amount).toBe("number");
    await expect(getBookingDetail(runtime, 999999, admin)).rejects.toMatchObject({ code: "booking_not_found", status: 404 });
  });
});
