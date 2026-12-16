import type { PostgresDatabase } from "../../src/db/postgres.ts";

// The five Channel Manager tables this feature owns.
export const CM_TABLES = [
  "cm_properties", "cm_bookings", "cm_blocks", "cm_ari_days", "cm_events",
];

const USER_PREFIX = "channel-manager-user-";

export type Row = Record<string, unknown>;

const id = (row: Row): number => Number(row.id);

// Shared helpers for the Channel Manager schema and operation tests. Every
// default is a legal row, so a test only states the field that breaks its
// rule. Users are named with a prefix so reset() can remove them without
// touching other suites.
export function createChannelManagerFixture(owner: PostgresDatabase) {
  let counter = 0;
  const tag = () => ++counter;

  async function insert(table: string, values: Row): Promise<Row> {
    const columns = Object.keys(values);
    const placeholders = columns.map((_, index) => `$${index + 1}`);
    const rows = (await owner.query(
      `INSERT INTO staycrew.${table} (${columns.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING *`,
      columns.map((column) => values[column]),
    )).rows;
    return rows[0] as Row;
  }

  async function user(role = "frontdesk"): Promise<number> {
    return id(await insert("users", {
      username: `${USER_PREFIX}${tag()}`, password_hash: "fixture-only", role,
    }));
  }

  async function property(values: Row = {}): Promise<number> {
    const n = tag();
    return id(await insert("properties", { name: `Channel Manager Property ${n}`, address: "1 Main St", ...values }));
  }

  async function configuredProperty(values: Row = {}): Promise<number> {
    const propertyId = await property();
    await propertyConfig(propertyId, values);
    return propertyId;
  }

  async function propertyConfig(propertyId: number, values: Row = {}): Promise<Row> {
    return insert("cm_properties", {
      property_id: propertyId,
      currency: "AUD",
      timezone: "Australia/Sydney",
      base_rate: 150,
      default_min_stay: 1,
      check_in_time: "15:00",
      check_out_time: "10:00",
      connection_status: "not_connected",
      ...values,
    });
  }

  async function booking(values: Row = {}): Promise<number> {
    const n = tag();
    return id(await insert("cm_bookings", {
      property_id: values.property_id ?? (await configuredProperty()),
      channex_booking_id: `cb-${n}`,
      latest_revision_id: `rev-${n}`,
      ota_name: "Booking.com",
      status: "confirmed",
      last_revision_type: "new",
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-04",
      guest_name: `Guest ${n}`,
      currency: "AUD",
      ...values,
    }));
  }

  async function block(values: Row = {}): Promise<number> {
    const n = tag();
    return id(await insert("cm_blocks", {
      property_id: values.property_id ?? (await configuredProperty()),
      start_date: "2030-02-01",
      end_date: "2030-02-04",
      kind: "maintenance",
      ...values,
    }));
  }

  async function ariDay(values: Row = {}): Promise<number> {
    const n = tag();
    return id(await insert("cm_ari_days", {
      property_id: values.property_id ?? (await configuredProperty()),
      ari_date: "2030-03-01",
      ...values,
    }));
  }

  async function event(values: Row = {}): Promise<number> {
    return id(await insert("cm_events", {
      via: "system", action: "fixture", entity_type: "property", entity_id: 1, ...values,
    }));
  }

  async function reset(): Promise<void> {
    await owner.query(`TRUNCATE ${CM_TABLES.map((table) => `staycrew.${table}`).join(", ")} RESTART IDENTITY CASCADE`);
    await owner.query("DELETE FROM staycrew.users WHERE username LIKE $1", [`${USER_PREFIX}%`]);
    // Remove the fixture's own properties so tests stay independent.
    await owner.query("DELETE FROM staycrew.properties WHERE name LIKE 'Channel Manager Property%'");
  }

  return {
    insert, user, property, configuredProperty, propertyConfig, booking, block, ariDay, event, reset,
  };
}

export type ChannelManagerFixture = ReturnType<typeof createChannelManagerFixture>;
