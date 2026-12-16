import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import { createChannelManagerFixture, CM_TABLES } from "./channel-manager-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createChannelManagerFixture(owner);

async function expectCode(work: () => Promise<unknown>, code: string): Promise<void> {
  await expect(work()).rejects.toMatchObject({ code });
}

beforeAll(async () => {
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1")]);
  await owner.query("GRANT USAGE ON SCHEMA staycrew TO staycrew_probe");
  for (const table of CM_TABLES) {
    await owner.query(`GRANT SELECT ON staycrew.${table} TO staycrew_probe`);
  }
});

beforeEach(async () => {
  await fixture.reset();
});

afterAll(async () => {
  await fixture.reset();
  await Promise.all([owner.close(), runtime.close()]);
});

describe("Channel Manager schema: user roles", () => {
  it("accepts frontdesk and still rejects an unknown role", async () => {
    expect(await fixture.user("frontdesk")).toBeGreaterThan(0);
    expect(await fixture.user("admin")).toBeGreaterThan(0);
    await expectCode(() => fixture.user("manager"), "23514");
  });
});

describe("Channel Manager schema: cm_properties", () => {
  it("requires all three Channex ids when the property is connected", async () => {
    const propertyId = await fixture.property();
    await expectCode(() => fixture.propertyConfig(propertyId, { connection_status: "connected" }), "23514");
  });

  it("refuses a duplicate channex_property_id", async () => {
    const firstId = await fixture.property();
    const secondId = await fixture.property();
    await fixture.propertyConfig(firstId, { channex_property_id: "cx-1", channex_room_type_id: "rt-1", channex_rate_plan_id: "rp-1", connection_status: "connected" });
    await expectCode(() => fixture.propertyConfig(secondId, { channex_property_id: "cx-1", channex_room_type_id: "rt-2", channex_rate_plan_id: "rp-2", connection_status: "connected" }), "23505");
  });

  it("requires a three-letter capital currency", async () => {
    for (const currency of ["aud", "AUD1"]) {
      const propertyId = await fixture.property();
      await expectCode(() => fixture.propertyConfig(propertyId, { currency }), "23514");
    }
  });

  it("requires a positive base rate", async () => {
    for (const base_rate of [0, -1]) {
      const propertyId = await fixture.property();
      await expectCode(() => fixture.propertyConfig(propertyId, { base_rate }), "23514");
    }
  });

  it("bounds default_min_stay at 1 to 365", async () => {
    for (const default_min_stay of [0, 366]) {
      const propertyId = await fixture.property();
      await expectCode(() => fixture.propertyConfig(propertyId, { default_min_stay }), "23514");
    }
  });

  it("accepts a connected property with all three Channex ids", async () => {
    const propertyId = await fixture.property();
    const row = await fixture.propertyConfig(propertyId, {
      channex_property_id: "cx-1", channex_room_type_id: "rt-1", channex_rate_plan_id: "rp-1",
      connection_status: "connected",
    });
    expect(row.channex_property_id).toBe("cx-1");
  });
});

describe("Channel Manager schema: cm_bookings", () => {
  it("requires check_out_date after check_in_date", async () => {
    const propertyId = await fixture.configuredProperty();
    await expectCode(() => fixture.insert("cm_bookings", {
      property_id: propertyId, channex_booking_id: "cb-1", latest_revision_id: "rev-1",
      ota_name: "Booking.com", status: "confirmed", last_revision_type: "new",
      check_in_date: "2030-01-04", check_out_date: "2030-01-04", guest_name: "G",
    }), "23514");
  });

  it("bounds the status and revision type domains", async () => {
    const propertyId = await fixture.configuredProperty();
    await expectCode(() => fixture.insert("cm_bookings", {
      property_id: propertyId, channex_booking_id: "cb-1", latest_revision_id: "rev-1",
      ota_name: "Booking.com", status: "maybe", last_revision_type: "new",
      check_in_date: "2030-01-01", check_out_date: "2030-01-04", guest_name: "G",
    }), "23514");
    await expectCode(() => fixture.insert("cm_bookings", {
      property_id: propertyId, channex_booking_id: "cb-1", latest_revision_id: "rev-1",
      ota_name: "Booking.com", status: "confirmed", last_revision_type: "deleted",
      check_in_date: "2030-01-01", check_out_date: "2030-01-04", guest_name: "G",
    }), "23514");
  });

  it("refuses a duplicate channex_booking_id", async () => {
    const propertyId = await fixture.configuredProperty();
    await fixture.booking({ property_id: propertyId, channex_booking_id: "cb-1" });
    await expectCode(() => fixture.booking({ property_id: propertyId, channex_booking_id: "cb-1" }), "23505");
  });
});

describe("Channel Manager schema: cm_blocks", () => {
  it("requires end after start and a valid kind", async () => {
    const propertyId = await fixture.configuredProperty();
    await expectCode(() => fixture.insert("cm_blocks", {
      property_id: propertyId, start_date: "2030-01-04", end_date: "2030-01-04", kind: "maintenance",
    }), "23514");
    await expectCode(() => fixture.insert("cm_blocks", {
      property_id: propertyId, start_date: "2030-01-01", end_date: "2030-01-04", kind: "vacation",
    }), "23514");
    expect(await fixture.block({ property_id: propertyId, kind: "other" })).toBeGreaterThan(0);
  });
});

describe("Channel Manager schema: cm_ari_days", () => {
  it("bounds the rate and min_stay_arrival", async () => {
    const propertyId = await fixture.configuredProperty();
    await expectCode(() => fixture.ariDay({ property_id: propertyId, ari_date: "2030-01-01", rate: 0 }), "23514");
    await expectCode(() => fixture.ariDay({ property_id: propertyId, ari_date: "2030-01-01", min_stay_arrival: 0 }), "23514");
    await expectCode(() => fixture.ariDay({ property_id: propertyId, ari_date: "2030-01-01", min_stay_arrival: 366 }), "23514");
  });

  it("enforces the primary key (property_id, ari_date)", async () => {
    const propertyId = await fixture.configuredProperty();
    await fixture.ariDay({ property_id: propertyId, ari_date: "2030-01-01" });
    await expectCode(() => fixture.ariDay({ property_id: propertyId, ari_date: "2030-01-01" }), "23505");
  });
});

describe("Channel Manager schema: row level security", () => {
  it("enables row level security on every table", async () => {
    const rows = (await owner.query(
      `SELECT relname, relrowsecurity FROM pg_class
       WHERE relnamespace = 'staycrew'::regnamespace AND relkind = 'r' AND relname = ANY($1::text[])
       ORDER BY relname`,
      [CM_TABLES],
    )).rows;
    expect(rows.map((row) => row.relname)).toEqual([...CM_TABLES].sort());
    expect(rows.every((row) => row.relrowsecurity)).toBe(true);
  });

  it("gives a non-backend role no rows", async () => {
    await owner.transaction(async (client) => {
      await client.query("SET LOCAL ROLE staycrew_probe");
      for (const table of CM_TABLES) {
        const rows = (await client.query(`SELECT count(*) AS count FROM staycrew.${table}`)).rows;
        expect(Number(rows[0].count)).toBe(0);
      }
    });
  });

  it("lets the backend role insert and select cm_events but not update or delete", async () => {
    const inserted = await runtime.query(
      `INSERT INTO staycrew.cm_events (via, action, entity_type, entity_id) VALUES ('system', 'fixture', 'property', 1) RETURNING id`,
    );
    expect(inserted.rows[0].id).toBeGreaterThan(0);
    const rows = (await runtime.query("SELECT id FROM staycrew.cm_events")).rows;
    expect(rows.length).toBeGreaterThan(0);
    await expectCode(() => runtime.query("UPDATE staycrew.cm_events SET action = 'changed'"), "42501");
    await expectCode(() => runtime.query("DELETE FROM staycrew.cm_events"), "42501");
  });
});

describe("Channel Manager schema: cascade", () => {
  it("deleting a staycrew.properties row cascades to its cm_* rows", async () => {
    const propertyId = await fixture.configuredProperty();
    await fixture.booking({ property_id: propertyId });
    await fixture.block({ property_id: propertyId });
    await fixture.ariDay({ property_id: propertyId });
    await owner.query("DELETE FROM staycrew.properties WHERE id = $1", [propertyId]);
    for (const table of CM_TABLES) {
      const rows = (await owner.query(`SELECT count(*) AS count FROM staycrew.${table}`)).rows;
      expect(Number(rows[0].count)).toBe(0);
    }
  });
});
