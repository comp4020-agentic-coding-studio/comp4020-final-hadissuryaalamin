// Calendar read model, Manual Blocks and ARI rate/restriction updates
// (FR-16..FR-19). Channex HTTP calls (availability pushes through
// pushAvailabilityForWindow, restriction pushes) happen outside the
// PostgreSQL transaction.

import type { PoolClient } from "pg";
import type { PostgresDatabase } from "../../db/postgres.ts";
import {
  affectedWindow,
  addDays,
  availabilityFor,
  compactRestrictions,
  dayState,
  effectiveAri,
  effectiveAriForRange,
  enumerateDates,
  type AriDay,
  type AriDefaults,
  type Availability,
  type DayState,
} from "./availability.ts";
import {
  isChannexUpstreamError,
  sanitizeUpstreamMessage,
  type ChannexClient,
} from "./channex-client.ts";
import { ChannelManagerError } from "./errors.ts";
import {
  authorizeChannelManagerActor,
  parseInput,
  idSchema,
  blockInputSchema,
  blockUpdateInputSchema,
  ariInputSchema,
  calendarQuerySchema,
  type AriInput,
  type ChannelManagerActor,
} from "./types.ts";
import { recordCmEvent, writeCmAudit } from "./events.ts";
import { requireChannelManagerDatabase, withChannelManagerTransaction } from "./transaction.ts";
import { pushAvailabilityForWindow } from "./bookings.ts";

// ---------------------------------------------------------------------------
// Calendar read model types
// ---------------------------------------------------------------------------

export type BookingBar = {
  id: number;
  guest_name: string;
  ota_name: string;
  check_in_date: string;
  check_out_date: string;
};

export type BlockBar = {
  id: number;
  kind: string;
  label: string;
  start_date: string;
  end_date: string;
};

export type Day = {
  date: string;
  state: DayState;
  availability: Availability;
  rate: string;
  min_stay_arrival: number;
  stop_sell: boolean;
  booking: BookingBar | null;
  block: BlockBar | null;
};

export type CalendarStayInput = {
  id: number;
  check_in_date: string;
  check_out_date: string;
  guest_name: string;
  ota_name: string;
};

export type CalendarBlockInput = {
  id: number;
  start_date: string;
  end_date: string;
  kind: string;
  label: string;
};

export type CalendarResult = {
  days: Day[];
  bookings: BookingBar[];
  blocks: BlockBar[];
};

/** The pure day calculation behind `getPropertyCalendar`: for every date of
 * [from, to] the state, availability, effective ARI values and the booking
 * and block covering that date. */
export function buildCalendarDays(
  from: string,
  to: string,
  stays: readonly CalendarStayInput[],
  blocks: readonly CalendarBlockInput[],
  ariDays: readonly AriDay[],
  defaults: AriDefaults,
): CalendarResult {
  const bookings: BookingBar[] = stays
    .filter((stay) => stay.check_in_date <= to && stay.check_out_date > from)
    .map((stay) => ({
      id: stay.id,
      guest_name: stay.guest_name,
      ota_name: stay.ota_name,
      check_in_date: stay.check_in_date,
      check_out_date: stay.check_out_date,
    }));
  const blockBars: BlockBar[] = blocks
    .filter((block) => block.start_date <= to && block.end_date > from)
    .map((block) => ({
      id: block.id,
      kind: block.kind,
      label: block.label,
      start_date: block.start_date,
      end_date: block.end_date,
    }));
  const days: Day[] = enumerateDates(from, to).map((date) => {
    const state = dayState(date, stays, blocks);
    const ariDay = ariDays.find((day) => day.date === date) ?? { date, rate: null, min_stay_arrival: null, stop_sell: false };
    const effective = effectiveAri(ariDay, defaults);
    const booking = stays.find((stay) => stay.check_in_date <= date && date < stay.check_out_date) ?? null;
    const block = blocks.find((entry) => entry.start_date <= date && date < entry.end_date) ?? null;
    return {
      date,
      state,
      availability: availabilityFor(date, stays, blocks),
      rate: effective.rate,
      min_stay_arrival: effective.min_stay_arrival,
      stop_sell: effective.stop_sell,
      booking: booking
        ? {
            id: booking.id,
            guest_name: booking.guest_name,
            ota_name: booking.ota_name,
            check_in_date: booking.check_in_date,
            check_out_date: booking.check_out_date,
          }
        : null,
      block: block
        ? { id: block.id, kind: block.kind, label: block.label, start_date: block.start_date, end_date: block.end_date }
        : null,
    };
  });
  return { days, bookings, blocks: blockBars };
}

// ---------------------------------------------------------------------------
// Calendar query
// ---------------------------------------------------------------------------

type PropertyCalendarRow = {
  property_id: number;
  name: string;
  currency: string;
  timezone: string;
  base_rate: number;
  default_min_stay: number;
  connection_status: string;
};

const PROPERTY_CALENDAR_SQL = `SELECT p.id AS property_id, p.name,
  COALESCE(c.currency, 'AUD') AS currency,
  COALESCE(c.timezone, 'Australia/Sydney') AS timezone,
  COALESCE(c.base_rate, 150.00)::float8 AS base_rate,
  COALESCE(c.default_min_stay, 1)::float8 AS default_min_stay,
  COALESCE(c.connection_status, 'not_connected') AS connection_status
 FROM staycrew.properties p
 LEFT JOIN staycrew.cm_properties c ON c.property_id = p.id
 WHERE p.id = $1`;

export type PropertyCalendarView = {
  property: {
    property_id: number;
    name: string;
    currency: string;
    timezone: string;
    base_rate: number;
    default_min_stay: number;
    connection_status: string;
  };
  days: Day[];
  bookings: BookingBar[];
  blocks: BlockBar[];
};

export async function getPropertyCalendar(
  db: PostgresDatabase,
  query: unknown,
  actor: ChannelManagerActor,
): Promise<PropertyCalendarView> {
  authorizeChannelManagerActor(actor, ["admin", "frontdesk"]);
  const parsed = parseInput(calendarQuerySchema, query);
  requireChannelManagerDatabase(db);
  const propertyRow = (await db.query(PROPERTY_CALENDAR_SQL, [parsed.propertyId])).rows[0] as
    (PropertyCalendarRow & { base_rate: unknown; default_min_stay: unknown }) | undefined;
  if (!propertyRow) throw new ChannelManagerError("property_not_found");
  const property: PropertyCalendarRow = {
    property_id: Number(propertyRow.property_id),
    name: propertyRow.name,
    currency: propertyRow.currency,
    timezone: propertyRow.timezone,
    base_rate: Number(propertyRow.base_rate),
    default_min_stay: Number(propertyRow.default_min_stay),
    connection_status: propertyRow.connection_status,
  };
  const stays = (await db.query(
    `SELECT id, guest_name, ota_name, check_in_date::text AS check_in_date, check_out_date::text AS check_out_date
     FROM staycrew.cm_bookings
     WHERE property_id = $1 AND status = 'confirmed' AND check_in_date <= $2 AND check_out_date > $3`,
    [parsed.propertyId, parsed.to, parsed.from],
  )).rows.map((row) => ({
    id: Number(row.id),
    check_in_date: row.check_in_date,
    check_out_date: row.check_out_date,
    guest_name: row.guest_name,
    ota_name: row.ota_name,
  }));
  const blocks = (await db.query(
    `SELECT id, kind, label, start_date::text AS start_date, end_date::text AS end_date
     FROM staycrew.cm_blocks
     WHERE property_id = $1 AND start_date <= $2 AND end_date > $3`,
    [parsed.propertyId, parsed.to, parsed.from],
  )).rows.map((row) => ({
    id: Number(row.id),
    start_date: row.start_date,
    end_date: row.end_date,
    kind: row.kind,
    label: row.label,
  }));
  const ariDays = (await db.query(
    `SELECT ari_date::text AS ari_date, rate::float8 AS rate, min_stay_arrival::float8 AS min_stay_arrival, stop_sell
     FROM staycrew.cm_ari_days
     WHERE property_id = $1 AND ari_date >= $2 AND ari_date <= $3`,
    [parsed.propertyId, parsed.from, parsed.to],
  )).rows.map((row) => ({
    date: row.ari_date,
    rate: row.rate === null ? null : Number(row.rate),
    min_stay_arrival: row.min_stay_arrival === null ? null : Number(row.min_stay_arrival),
    stop_sell: Boolean(row.stop_sell),
  }));
  const result = buildCalendarDays(parsed.from, parsed.to, stays, blocks, ariDays, {
    base_rate: property.base_rate,
    default_min_stay: property.default_min_stay,
  });
  return {
    property,
    days: result.days,
    bookings: result.bookings,
    blocks: result.blocks,
  };
}

// ---------------------------------------------------------------------------
// Shared transaction helpers
// ---------------------------------------------------------------------------

function actorUserId(actor: ChannelManagerActor): number {
  if (actor.userId === null) throw new ChannelManagerError("channel_manager_unavailable");
  return actor.userId;
}

async function ensurePropertyExists(client: PoolClient, propertyId: number): Promise<void> {
  const row = (await client.query("SELECT id FROM staycrew.properties WHERE id = $1", [propertyId])).rows[0];
  if (!row) throw new ChannelManagerError("property_not_found");
}

/** A property that was never configured has no cm_properties row; create it
 * with the schema defaults. */
async function ensureCmPropertiesRow(client: PoolClient, propertyId: number): Promise<void> {
  await client.query(
    "INSERT INTO staycrew.cm_properties (property_id) VALUES ($1) ON CONFLICT (property_id) DO NOTHING",
    [propertyId],
  );
}

type PropertySyncState = { ari_sync_pending: boolean; connection_status: string; last_error: string | null };

async function readPropertySyncState(db: PostgresDatabase, propertyId: number): Promise<PropertySyncState | undefined> {
  const row = (await db.query(
    "SELECT ari_sync_pending, connection_status, last_error FROM staycrew.cm_properties WHERE property_id = $1",
    [propertyId],
  )).rows[0] as PropertySyncState | undefined;
  return row;
}

function syncStateResult(state: PropertySyncState | undefined): { sync_pending: boolean; sync_error?: string } {
  return {
    sync_pending: Boolean(state?.ari_sync_pending),
    sync_error: state && state.connection_status === "sync_error" ? (state.last_error ?? undefined) : undefined,
  };
}

// ---------------------------------------------------------------------------
// Manual blocks
// ---------------------------------------------------------------------------

export type ManualBlockResult = {
  block_id: number;
  sync_pending: boolean;
  sync_error?: string;
};

type BlockRow = { id: number; property_id: number; start_date: string; end_date: string };

async function getBlockRow(client: PoolClient, blockId: number): Promise<BlockRow | undefined> {
  const row = (await client.query(
    `SELECT id, property_id, start_date::text AS start_date, end_date::text AS end_date
     FROM staycrew.cm_blocks WHERE id = $1`,
    [blockId],
  )).rows[0] as BlockRow | undefined;
  return row;
}

/** A confirmed booking of the property overlaps [start, end) when
 * check_in_date < end AND check_out_date > start (half-open). */
async function findBookingOverlap(
  client: PoolClient,
  propertyId: number,
  start: string,
  end: string,
): Promise<{ id: number; guest_name: string; check_in_date: string; check_out_date: string } | undefined> {
  return (await client.query(
    `SELECT id, guest_name, check_in_date::text AS check_in_date, check_out_date::text AS check_out_date
     FROM staycrew.cm_bookings
     WHERE property_id = $1 AND status = 'confirmed' AND check_in_date < $2 AND check_out_date > $3`,
    [propertyId, end, start],
  )).rows[0] as
    | { id: number; guest_name: string; check_in_date: string; check_out_date: string }
    | undefined;
}

/** Another block overlaps [start, end). */
async function findBlockOverlap(
  client: PoolClient,
  propertyId: number,
  start: string,
  end: string,
  excludeBlockId?: number,
): Promise<unknown> {
  const row = (await client.query(
    `SELECT id FROM staycrew.cm_blocks WHERE property_id = $1 AND start_date < $2 AND end_date > $3${
      excludeBlockId !== undefined ? " AND id <> $4" : ""
    }`,
    excludeBlockId !== undefined
      ? [propertyId, end, start, excludeBlockId]
      : [propertyId, end, start],
  )).rows[0];
  return row;
}

export async function createManualBlock(
  db: PostgresDatabase,
  client: ChannexClient | null,
  input: unknown,
  actor: ChannelManagerActor,
): Promise<ManualBlockResult> {
  authorizeChannelManagerActor(actor, ["admin", "frontdesk"]);
  const parsed = parseInput(blockInputSchema, input);
  requireChannelManagerDatabase(db);
  const propertyId = parsed.property_id;
  let blockId = 0;
  await withChannelManagerTransaction(db, async (clientTx) => {
    await ensurePropertyExists(clientTx, propertyId);
    await ensureCmPropertiesRow(clientTx, propertyId);
    const prop = (await clientTx.query(
      "SELECT connection_status FROM staycrew.cm_properties WHERE property_id = $1",
      [propertyId],
    )).rows[0] as { connection_status: string } | undefined;
    const conflict = await findBookingOverlap(clientTx, propertyId, parsed.start_date, parsed.end_date);
    if (conflict) {
      throw new ChannelManagerError("booking_conflict", {
        booking: {
          id: conflict.id,
          guest_name: conflict.guest_name,
          check_in_date: conflict.check_in_date,
          check_out_date: conflict.check_out_date,
        },
      });
    }
    const blockConflict = await findBlockOverlap(clientTx, propertyId, parsed.start_date, parsed.end_date);
    if (blockConflict) throw new ChannelManagerError("block_conflict");
    const inserted = await clientTx.query(
      `INSERT INTO staycrew.cm_blocks (property_id, start_date, end_date, kind, label, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [propertyId, parsed.start_date, parsed.end_date, parsed.kind, parsed.label, parsed.notes, actorUserId(actor)],
    );
    blockId = Number(inserted.rows[0].id);
    if (prop && prop.connection_status !== "not_connected") {
      await clientTx.query(
        "UPDATE staycrew.cm_properties SET ari_sync_pending = true WHERE property_id = $1",
        [propertyId],
      );
    }
    await recordCmEvent(clientTx, actor, {
      action: "manual-block-create",
      entityType: "block",
      entityId: blockId,
      propertyId,
      detail: {
        property_id: propertyId,
        block_id: blockId,
        start_date: parsed.start_date,
        end_date: parsed.end_date,
        kind: parsed.kind,
      },
    });
  });
  await writeCmAudit(db, actor, "manual-block-create", `Manual block ${blockId} created`);
  // Push availability for the block's nights: [start_date, end_date - 1 day].
  if (client) {
    const window = { from: parsed.start_date, to: addDays(parsed.end_date, -1) };
    await pushAvailabilityForWindow(db, client, propertyId, window);
  }
  const state = await readPropertySyncState(db, propertyId);
  return { block_id: blockId, ...syncStateResult(state) };
}

export async function updateManualBlock(
  db: PostgresDatabase,
  client: ChannexClient | null,
  blockId: unknown,
  input: unknown,
  actor: ChannelManagerActor,
): Promise<ManualBlockResult> {
  authorizeChannelManagerActor(actor, ["admin", "frontdesk"]);
  const id = parseInput(idSchema, blockId);
  const parsed = parseInput(blockUpdateInputSchema, input);
  requireChannelManagerDatabase(db);
  const block = await withChannelManagerTransaction(db, async (clientTx) => {
    const found = await getBlockRow(clientTx, id);
    if (!found) throw new ChannelManagerError("block_not_found");
    await ensurePropertyExists(clientTx, found.property_id);
    await ensureCmPropertiesRow(clientTx, found.property_id);
    const conflict = await findBookingOverlap(clientTx, found.property_id, parsed.start_date, parsed.end_date);
    if (conflict) {
      throw new ChannelManagerError("booking_conflict", {
        booking: {
          id: conflict.id,
          guest_name: conflict.guest_name,
          check_in_date: conflict.check_in_date,
          check_out_date: conflict.check_out_date,
        },
      });
    }
    const blockConflict = await findBlockOverlap(clientTx, found.property_id, parsed.start_date, parsed.end_date, id);
    if (blockConflict) throw new ChannelManagerError("block_conflict");
    await clientTx.query(
      "UPDATE staycrew.cm_blocks SET start_date = $2, end_date = $3, kind = $4, label = $5, notes = $6, updated_at = clock_timestamp() WHERE id = $1",
      [id, parsed.start_date, parsed.end_date, parsed.kind, parsed.label, parsed.notes],
    );
    const prop = (await clientTx.query(
      "SELECT connection_status FROM staycrew.cm_properties WHERE property_id = $1",
      [found.property_id],
    )).rows[0] as { connection_status: string } | undefined;
    if (prop && prop.connection_status !== "not_connected") {
      await clientTx.query(
        "UPDATE staycrew.cm_properties SET ari_sync_pending = true WHERE property_id = $1",
        [found.property_id],
      );
    }
    await recordCmEvent(clientTx, actor, {
      action: "manual-block-update",
      entityType: "block",
      entityId: id,
      propertyId: found.property_id,
      detail: {
        property_id: found.property_id,
        block_id: id,
        start_date: parsed.start_date,
        end_date: parsed.end_date,
        kind: parsed.kind,
      },
    });
    return found;
  });
  await writeCmAudit(db, actor, "manual-block-update", `Manual block ${id} updated`);
  if (client) {
    // Push over the union of the old and the new ranges.
    const window = affectedWindow([
      { start: block.start_date, end: block.end_date },
      { start: parsed.start_date, end: parsed.end_date },
    ]);
    if (window) await pushAvailabilityForWindow(db, client, block.property_id, window);
  }
  const state = await readPropertySyncState(db, block.property_id);
  return { block_id: id, ...syncStateResult(state) };
}

export async function deleteManualBlock(
  db: PostgresDatabase,
  client: ChannexClient | null,
  blockId: unknown,
  actor: ChannelManagerActor,
): Promise<ManualBlockResult> {
  authorizeChannelManagerActor(actor, ["admin", "frontdesk"]);
  const id = parseInput(idSchema, blockId);
  requireChannelManagerDatabase(db);
  const block = await withChannelManagerTransaction(db, async (clientTx) => {
    const found = await getBlockRow(clientTx, id);
    if (!found) throw new ChannelManagerError("block_not_found");
    await ensurePropertyExists(clientTx, found.property_id);
    await ensureCmPropertiesRow(clientTx, found.property_id);
    await clientTx.query("DELETE FROM staycrew.cm_blocks WHERE id = $1", [id]);
    await recordCmEvent(clientTx, actor, {
      action: "manual-block-delete",
      entityType: "block",
      entityId: id,
      propertyId: found.property_id,
      detail: { property_id: found.property_id, block_id: id },
    });
    return found;
  });
  await writeCmAudit(db, actor, "manual-block-delete", `Manual block ${id} deleted`);
  if (client) {
    // Push the freed nights so unbooked nights reopen.
    const window = { from: block.start_date, to: addDays(block.end_date, -1) };
    await pushAvailabilityForWindow(db, client, block.property_id, window);
  }
  const state = await readPropertySyncState(db, block.property_id);
  return { block_id: id, ...syncStateResult(state) };
}

// ---------------------------------------------------------------------------
// ARI rate / restriction updates
// ---------------------------------------------------------------------------

export type AriDaysResult = {
  updated_days: number;
  sync_pending: boolean;
  sync_error?: string;
};

export function buildAriUpsert(parsed: AriInput, dates: string[], updatedBy: number) {
  const suppliedColumns: ("rate" | "min_stay_arrival" | "stop_sell")[] = [];
  if (parsed.rate !== undefined) suppliedColumns.push("rate");
  if (parsed.min_stay_arrival !== undefined) suppliedColumns.push("min_stay_arrival");
  if (parsed.stop_sell !== undefined) suppliedColumns.push("stop_sell");
  const rowParamsFor = (date: string): unknown[] => {
    const rowParams: unknown[] = [parsed.property_id, date];
    for (const column of suppliedColumns) {
      const value = column === "rate" ? parsed.rate : column === "min_stay_arrival" ? parsed.min_stay_arrival : parsed.stop_sell;
      rowParams.push(value as number | boolean);
    }
    return rowParams;
  };
  const params: unknown[] = [];
  for (const date of dates) {
    for (const value of rowParamsFor(date)) params.push(value);
  }
  const updatedByPlaceholder = `$${params.length + 1}`;
  params.push(updatedBy);
  const rowSqls: string[] = [];
  let offset = 0;
  for (const date of dates) {
    const rowParams = rowParamsFor(date);
    const placeholders = rowParams.map((_, index) => `$${offset + index + 1}`);
    rowSqls.push(`(${placeholders.join(",")}, ${updatedByPlaceholder}, clock_timestamp())`);
    offset += rowParams.length;
  }
  const columns = ["property_id", "ari_date", ...suppliedColumns, "updated_by", "updated_at"];
  const valuesSql = rowSqls.join(", ");
  const updateSet = [
    ...suppliedColumns.map((column) => `${column} = EXCLUDED.${column}`),
    `updated_by = ${updatedByPlaceholder}`,
    "updated_at = clock_timestamp()",
  ].join(", ");
  const sql = `INSERT INTO staycrew.cm_ari_days (${columns.join(", ")})
    VALUES ${valuesSql}
    ON CONFLICT (property_id, ari_date) DO UPDATE SET ${updateSet}`;
  return { sql, params };
}

export async function updateAriDays(
  db: PostgresDatabase,
  client: ChannexClient | null,
  input: unknown,
  actor: ChannelManagerActor,
): Promise<AriDaysResult> {
  authorizeChannelManagerActor(actor, ["admin", "frontdesk"]);
  const parsed = parseInput(ariInputSchema, input);
  requireChannelManagerDatabase(db);
  const propertyId = parsed.property_id;
  const dates = enumerateDates(parsed.start_date, parsed.end_date);
  let connected = false;
  let baseRate = 150;
  let defaultMinStay = 1;
  let channexPropertyId: string | null = null;
  let channexRatePlanId: string | null = null;
  await withChannelManagerTransaction(db, async (clientTx) => {
    await ensurePropertyExists(clientTx, propertyId);
    await ensureCmPropertiesRow(clientTx, propertyId);
    const prop = (await clientTx.query(
      `SELECT base_rate, default_min_stay, connection_status, channex_property_id, channex_rate_plan_id
       FROM staycrew.cm_properties WHERE property_id = $1`,
      [propertyId],
    )).rows[0] as
      | { base_rate: unknown; default_min_stay: unknown; connection_status: string; channex_property_id: string | null; channex_rate_plan_id: string | null }
      | undefined;
    if (!prop) throw new ChannelManagerError("property_not_found");
    baseRate = Number(prop.base_rate);
    defaultMinStay = Number(prop.default_min_stay);
    connected = prop.connection_status !== "not_connected";
    channexPropertyId = prop.channex_property_id;
    channexRatePlanId = prop.channex_rate_plan_id;
    const { sql, params } = buildAriUpsert(parsed, dates, actorUserId(actor));
    await clientTx.query(sql, params);
    if (connected) {
      await clientTx.query(
        "UPDATE staycrew.cm_properties SET ari_sync_pending = true WHERE property_id = $1",
        [propertyId],
      );
    }
    await recordCmEvent(clientTx, actor, {
      action: "ari-update",
      entityType: "property",
      entityId: propertyId,
      propertyId,
      detail: { property_id: propertyId, start_date: parsed.start_date, end_date: parsed.end_date, days: dates.length },
    });
  });
  await writeCmAudit(db, actor, "ari-update", `ARI update for property ${propertyId}`);
  // After the commit: if connected, read the effective values for the range,
  // compact them and push restrictions once. No availability push (AC-10).
  let pushed = false;
  if (connected && client && channexPropertyId && channexRatePlanId) {
    const stored = (await db.query(
      `SELECT ari_date::text AS ari_date, rate::float8 AS rate, min_stay_arrival::float8 AS min_stay_arrival, stop_sell
       FROM staycrew.cm_ari_days WHERE property_id = $1 AND ari_date >= $2 AND ari_date <= $3`,
      [propertyId, parsed.start_date, parsed.end_date],
    )).rows.map((row) => ({
      date: row.ari_date,
      rate: row.rate === null ? null : Number(row.rate),
      min_stay_arrival: row.min_stay_arrival === null ? null : Number(row.min_stay_arrival),
      stop_sell: Boolean(row.stop_sell),
    }));
    const effective = effectiveAriForRange(parsed.start_date, parsed.end_date, stored, {
      base_rate: baseRate,
      default_min_stay: defaultMinStay,
    });
    const ranges = compactRestrictions(effective);
    try {
      await client.pushRestrictions(ranges.map((range) => ({
        ...range,
        channex_property_id: channexPropertyId!,
        channex_rate_plan_id: channexRatePlanId!,
      })));
      pushed = true;
    } catch (error) {
      if (!isChannexUpstreamError(error)) throw error;
      const message = sanitizeUpstreamMessage(error);
      await withChannelManagerTransaction(db, async (clientTx) => {
        await clientTx.query(
          "UPDATE staycrew.cm_properties SET ari_sync_pending = true, connection_status = 'sync_error', last_error = $1 WHERE property_id = $2",
          [message, propertyId],
        );
      });
      const state = await readPropertySyncState(db, propertyId);
      return { updated_days: dates.length, sync_pending: true, sync_error: state?.last_error ?? message };
    }
  }
  if (pushed) {
    await withChannelManagerTransaction(db, async (clientTx) => {
      await clientTx.query(
        "UPDATE staycrew.cm_properties SET ari_sync_pending = false, connection_status = 'connected', last_synced_at = now(), last_error = NULL WHERE property_id = $1",
        [propertyId],
      );
    });
  }
  const state = await readPropertySyncState(db, propertyId);
  return {
    updated_days: dates.length,
    sync_pending: Boolean(state?.ari_sync_pending),
    sync_error: state && state.connection_status === "sync_error" ? (state.last_error ?? undefined) : undefined,
  };
}
