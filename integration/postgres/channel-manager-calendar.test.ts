import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { ChannelManagerActor } from "../../src/features/channel-manager/types.ts";
import { ChannelManagerError } from "../../src/features/channel-manager/errors.ts";
import {
  createManualBlock,
  deleteManualBlock,
  getPropertyCalendar,
  updateAriDays,
  updateManualBlock,
} from "../../src/features/channel-manager/calendar.ts";
import { InMemoryChannexClient } from "../../src/features/channel-manager/channex-client.ts";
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

async function ariCount(propertyId: number, from: string, to: string): Promise<number> {
  const rows = (await runtime.query(
    "SELECT count(*) AS count FROM staycrew.cm_ari_days WHERE property_id = $1 AND ari_date >= $2 AND ari_date <= $3",
    [propertyId, from, to],
  )).rows;
  return Number(rows[0].count);
}

describe("Channel Manager calendar: read model", () => {
  it("shows open, booked and blocked days with effective ARI inheriting the property defaults", async () => {
    const propertyId = await connectedProperty();
    await addBooking(propertyId, {
      channex_booking_id: "cb-1", latest_revision_id: "rev-1",
      check_in_date: "2030-01-02", check_out_date: "2030-01-04",
    });
    await fixture.ariDay({ property_id: propertyId, ari_date: "2030-01-01", rate: 240, min_stay_arrival: 2 });
    await fixture.ariDay({ property_id: propertyId, ari_date: "2030-01-05", stop_sell: true });
    await fixture.block({ property_id: propertyId, start_date: "2030-01-06", end_date: "2030-01-08", kind: "maintenance" });
    const view = await getPropertyCalendar(runtime, { propertyId: propertyId, from: "2030-01-01", to: "2030-01-07" }, admin);
    const byDate = new Map(view.days.map((day) => [day.date, day]));
    expect(byDate.get("2030-01-01")?.state).toBe("open");
    expect(byDate.get("2030-01-01")?.availability).toBe(1);
    expect(byDate.get("2030-01-01")?.rate).toBe("240.00");
    expect(byDate.get("2030-01-01")?.min_stay_arrival).toBe(2);
    expect(byDate.get("2030-01-01")?.stop_sell).toBe(false);
    expect(byDate.get("2030-01-04")?.rate).toBe("150.00");
    expect(byDate.get("2030-01-04")?.min_stay_arrival).toBe(1);
    expect(byDate.get("2030-01-02")?.state).toBe("booked");
    expect(byDate.get("2030-01-02")?.availability).toBe(0);
    expect(byDate.get("2030-01-03")?.state).toBe("booked");
    expect(byDate.get("2030-01-04")?.state).toBe("open");
    expect(byDate.get("2030-01-05")?.stop_sell).toBe(true);
    expect(byDate.get("2030-01-06")?.state).toBe("blocked");
    expect(byDate.get("2030-01-06")?.availability).toBe(0);
  });
});

describe("Channel Manager calendar: manual blocks", () => {
  it("createManualBlock blocks nights 26 and 27 only and pushes one availability batch", async () => {
    const propertyId = await connectedProperty();
    const client = new InMemoryChannexClient();
    const result = await createManualBlock(runtime, client, {
      property_id: propertyId, start_date: "2026-12-26", end_date: "2026-12-28", kind: "maintenance",
    }, admin);
    expect(result.block_id).toBeGreaterThan(0);
    const pushes = client.callsTo("pushAvailability");
    expect(pushes).toHaveLength(1);
    expect(pushes[0].args).toEqual([
      { date_from: "2026-12-26", date_to: "2026-12-27", availability: 0, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
    ]);
    expect(client.callsTo("pushRestrictions")).toHaveLength(0);
    const view = await getPropertyCalendar(runtime, { propertyId: propertyId, from: "2026-12-26", to: "2026-12-28" }, admin);
    expect(view.days.map((day) => day.state)).toEqual(["blocked", "blocked", "open"]);
  });

  it("keeps a block's real start and end dates even when they extend past the window", async () => {
    const propertyId = await connectedProperty();
    await fixture.block({ property_id: propertyId, start_date: "2026-12-20", end_date: "2027-01-05", kind: "maintenance" });
    const view = await getPropertyCalendar(runtime, { propertyId: propertyId, from: "2026-12-26", to: "2026-12-28" }, admin);
    expect(view.blocks).toEqual([{
      id: expect.any(Number), kind: "maintenance", label: "", start_date: "2026-12-20", end_date: "2027-01-05",
    }]);
  });

  it("refuses a block overlapping a confirmed booking and names the booking", async () => {
    const propertyId = await connectedProperty();
    await addBooking(propertyId, {
      channex_booking_id: "cb-1", latest_revision_id: "rev-1",
      check_in_date: "2026-12-27", check_out_date: "2026-12-30",
    });
    const client = new InMemoryChannexClient();
    const attempt = createManualBlock(runtime, client, {
      property_id: propertyId, start_date: "2026-12-28", end_date: "2026-12-31", kind: "maintenance",
    }, admin);
    await expect(attempt).rejects.toMatchObject({ code: "booking_conflict", status: 409 });
    await expect(attempt).rejects.toMatchObject({ details: expect.objectContaining({
      booking: expect.objectContaining({ guest_name: expect.any(String) }),
    }) });
  });

  it("refuses an overlapping block", async () => {
    const propertyId = await connectedProperty();
    await fixture.block({ property_id: propertyId, start_date: "2026-12-26", end_date: "2026-12-28", kind: "maintenance" });
    const client = new InMemoryChannexClient();
    await expect(createManualBlock(runtime, client, {
      property_id: propertyId, start_date: "2026-12-27", end_date: "2026-12-30", kind: "maintenance",
    }, admin)).rejects.toMatchObject({ code: "block_conflict", status: 409 });
  });

  it("lets exactly one of two concurrent overlapping creates win", async () => {
    const propertyId = await connectedProperty();
    const client = new InMemoryChannexClient();
    const input = {
      property_id: propertyId, start_date: "2026-12-26", end_date: "2026-12-28", kind: "maintenance",
    };
    const results = await Promise.allSettled([
      createManualBlock(runtime, client, input, admin),
      createManualBlock(runtime, client, input, admin),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((result) => result.status === "rejected")[0];
    expect(rejected?.reason).toMatchObject({ code: "block_conflict", status: 409 });
  });

  it("updateManualBlock pushes availability over the old and new ranges", async () => {
    const propertyId = await connectedProperty();
    const client = new InMemoryChannexClient();
    const block = await createManualBlock(runtime, client, {
      property_id: propertyId, start_date: "2026-12-26", end_date: "2026-12-28", kind: "maintenance",
    }, admin);
    await updateManualBlock(runtime, client, block.block_id, {
      start_date: "2026-12-26", end_date: "2026-12-29", kind: "maintenance",
    }, admin);
    const pushes = client.callsTo("pushAvailability");
    expect(pushes).toHaveLength(2);
    expect(pushes[1].args).toEqual([
      { date_from: "2026-12-26", date_to: "2026-12-28", availability: 0, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
    ]);
  });

  it("deleteManualBlock reopens unbooked nights with availability 1", async () => {
    const propertyId = await connectedProperty();
    const client = new InMemoryChannexClient();
    const block = await createManualBlock(runtime, client, {
      property_id: propertyId, start_date: "2026-12-26", end_date: "2026-12-28", kind: "maintenance",
    }, admin);
    await deleteManualBlock(runtime, client, block.block_id, admin);
    const pushes = client.callsTo("pushAvailability");
    expect(pushes).toHaveLength(2);
    expect(pushes[1].args).toEqual([
      { date_from: "2026-12-26", date_to: "2026-12-27", availability: 1, channex_property_id: "cx-1", channex_room_type_id: "rt-1" },
    ]);
  });
});

describe("Channel Manager calendar: ARI updates", () => {
  it("stores 8 days in one edit, pushes exactly one restrictions batch and no availability push", async () => {
    const propertyId = await connectedProperty();
    const client = new InMemoryChannexClient();
    const result = await updateAriDays(runtime, client, {
      property_id: propertyId, start_date: "2026-12-24", end_date: "2026-12-31",
      rate: 240, min_stay_arrival: 2, stop_sell: false,
    }, admin);
    expect(result.updated_days).toBe(8);
    expect(await ariCount(propertyId, "2026-12-24", "2026-12-31")).toBe(8);
    expect(client.callsTo("pushAvailability")).toHaveLength(0);
    const restrictions = client.callsTo("pushRestrictions");
    expect(restrictions).toHaveLength(1);
    expect(restrictions[0].args).toEqual([
      { date_from: "2026-12-24", date_to: "2026-12-31", rate: "240.00", min_stay_arrival: 2, stop_sell: false, channex_property_id: "cx-1", channex_rate_plan_id: "rp-1" },
    ]);
  });

  it("a partial update keeps the stored min_stay_arrival and stop_sell", async () => {
    const propertyId = await connectedProperty();
    const client = new InMemoryChannexClient();
    await updateAriDays(runtime, client, {
      property_id: propertyId, start_date: "2026-12-24", end_date: "2026-12-26",
      rate: 240, min_stay_arrival: 2, stop_sell: false,
    }, admin);
    await updateAriDays(runtime, client, {
      property_id: propertyId, start_date: "2026-12-24", end_date: "2026-12-26", rate: 300,
    }, admin);
    const rows = (await runtime.query(
      "SELECT rate::text AS rate, min_stay_arrival, stop_sell FROM staycrew.cm_ari_days WHERE property_id = $1 AND ari_date = '2026-12-24'",
      [propertyId],
    )).rows[0] as { rate: string; min_stay_arrival: number; stop_sell: boolean };
    expect(rows).toMatchObject({ rate: "300.00", min_stay_arrival: 2, stop_sell: false });
  });

  it("accepts a range of 366 days", async () => {
    const propertyId = await connectedProperty();
    const client = new InMemoryChannexClient();
    const result = await updateAriDays(runtime, client, {
      property_id: propertyId, start_date: "2030-01-01", end_date: "2031-01-01", rate: 200,
    }, admin);
    expect(result.updated_days).toBe(366);
  });

  it("creates the cm_properties row for an ARI edit and a block on a never-configured property", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    await updateAriDays(runtime, client, {
      property_id: propertyId, start_date: "2030-01-01", end_date: "2030-01-03", rate: 200,
    }, admin);
    expect((await runtime.query("SELECT count(*) AS count FROM staycrew.cm_properties WHERE property_id = $1", [propertyId])).rows[0].count).toBe(1);
    await createManualBlock(runtime, client, {
      property_id: propertyId, start_date: "2030-02-01", end_date: "2030-02-03", kind: "maintenance",
    }, admin);
    expect((await runtime.query("SELECT count(*) AS count FROM staycrew.cm_properties WHERE property_id = $1", [propertyId])).rows[0].count).toBe(1);
  });

  it("keeps the local ARI change and sets sync_pending when the restrictions push fails", async () => {
    const propertyId = await connectedProperty();
    const client = new InMemoryChannexClient();
    client.failNext("pushRestrictions", 1);
    const result = await updateAriDays(runtime, client, {
      property_id: propertyId, start_date: "2026-12-24", end_date: "2026-12-26", rate: 240,
    }, admin);
    expect(result.updated_days).toBe(3);
    expect(result.sync_pending).toBe(true);
    expect(result.sync_error).toContain("Channex returned 503");
    expect(await ariCount(propertyId, "2026-12-24", "2026-12-26")).toBe(3);
    const prop = (await runtime.query(
      "SELECT connection_status, ari_sync_pending, last_error FROM staycrew.cm_properties WHERE property_id = $1",
      [propertyId],
    )).rows[0] as { connection_status: string; ari_sync_pending: boolean; last_error: string | null };
    expect(prop.connection_status).toBe("sync_error");
    expect(prop.ari_sync_pending).toBe(true);
  });
});

describe("Channel Manager calendar: events and secrets", () => {
  it("writes a cm_events row for every mutation and never stores a secret", async () => {
    const propertyId = await connectedProperty();
    const client = new InMemoryChannexClient();
    await createManualBlock(runtime, client, {
      property_id: propertyId, start_date: "2026-12-26", end_date: "2026-12-28", kind: "maintenance",
    }, admin);
    await updateAriDays(runtime, client, {
      property_id: propertyId, start_date: "2026-12-24", end_date: "2026-12-26", rate: 240,
    }, admin);
    const rows = (await owner.query("SELECT action, detail FROM staycrew.cm_events ORDER BY id")).rows;
    expect(rows.map((row) => row.action)).toEqual(expect.arrayContaining(["manual-block-create", "ari-update"]));
    for (const row of rows) {
      expect(JSON.stringify(row.detail)).not.toContain("secret");
    }
  });
});
