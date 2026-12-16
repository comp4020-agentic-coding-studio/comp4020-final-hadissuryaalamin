// Booking Revision ingestion, conflict flagging and booking queries
// (FR-09..FR-15). Channex HTTP calls (fetchRevisionFeed, ackRevision,
// pushAvailability) happen outside the PostgreSQL transaction; every
// database mutation runs in withChannelManagerTransaction.

import type { PoolClient } from "pg";
import type { PostgresDatabase } from "../../db/postgres.ts";
import {
  isChannexUpstreamError,
  sanitizeUpstreamMessage,
  type BookingRevision,
  type ChannexClient,
} from "./channex-client.ts";
import {
  affectedWindow,
  availabilityForDates,
  compactAvailability,
  daysBetween,
  hasConflict,
  type BlockRange,
} from "./availability.ts";
import { ChannelManagerError } from "./errors.ts";
import {
  authorizeChannelManagerActor,
  parseInput,
  idSchema,
  bookingsQuerySchema,
  type BookingsQuery,
  type ChannelManagerActor,
} from "./types.ts";
import { recordCmEvent, writeCmAudit } from "./events.ts";
import { requireChannelManagerDatabase, withChannelManagerTransaction } from "./transaction.ts";
import { pushFullAri } from "./properties.ts";

// ---------------------------------------------------------------------------
// Pure merge helper (FR-11: idempotency, out-of-order guard, PII preservation)
// ---------------------------------------------------------------------------

const PII_MASK = "***";

/** The booking fields the merge needs; database-only columns (id,
 * created_at, updated_at) are not part of the pure contract. */
export type BookingRecord = {
  property_id: number;
  channex_booking_id: string;
  latest_revision_id: string;
  seen_revision_ids: string[];
  ota_name: string;
  ota_reservation_code: string | null;
  status: "confirmed" | "cancelled";
  last_revision_type: "new" | "modified" | "cancelled";
  check_in_date: string;
  check_out_date: string;
  arrival_hour: string | null;
  guest_name: string;
  guest_email: string | null;
  guest_phone: string | null;
  adults: number;
  children: number;
  total_amount: number;
  currency: string;
  nightly_rates: { date: string; amount: number }[];
  notes: string | null;
  has_conflict: boolean;
  revision_updated_at: string | null;
  acked_at: string | null;
};

/** True when `existing` carries a strictly newer revision timestamp. */
export function isNewerRevision(existing: string | null, incoming: string | null): boolean {
  if (!existing || !incoming) return false;
  return new Date(existing).getTime() > new Date(incoming).getTime();
}

/** Channex masks guest email, phone and notes as `***` after an ACK. When the
 * incoming value is masked or null and a stored value exists, keep stored. */
function preserveStored(stored: string | null, incoming: string | null): string | null {
  if (stored !== null && (incoming === null || incoming === PII_MASK)) return stored;
  return incoming;
}

/** Merges one revision into the stored booking. Returns null when the
 * revision is out of order (a newer revision is already stored) and the
 * existing row when the revision was already seen (idempotent). */
export function mergeRevisionIntoBooking(existing: BookingRecord | null, revision: BookingRevision): BookingRecord | null {
  if (existing && existing.seen_revision_ids.includes(revision.revision_id)) return existing;
  if (existing && isNewerRevision(existing.revision_updated_at, revision.revision_updated_at)) return null;
  const status: BookingRecord["status"] = revision.status === "cancelled" ? "cancelled" : "confirmed";
  const base: BookingRecord = existing ?? {
    property_id: 0,
    channex_booking_id: revision.booking_id,
    latest_revision_id: revision.revision_id,
    seen_revision_ids: [],
    ota_name: revision.ota_name,
    ota_reservation_code: revision.ota_reservation_code,
    status,
    last_revision_type: revision.status,
    check_in_date: revision.check_in_date,
    check_out_date: revision.check_out_date,
    arrival_hour: revision.arrival_hour,
    guest_name: revision.guest_name,
    guest_email: revision.guest_email,
    guest_phone: revision.guest_phone,
    adults: revision.adults,
    children: revision.children,
    total_amount: revision.total_amount,
    currency: revision.currency,
    nightly_rates: revision.nightly_rates,
    notes: revision.notes,
    has_conflict: false,
    revision_updated_at: revision.revision_updated_at,
    acked_at: null,
  };
  return {
    ...base,
    latest_revision_id: revision.revision_id,
    seen_revision_ids: [...(existing?.seen_revision_ids ?? []), revision.revision_id],
    status,
    last_revision_type: revision.status,
    check_in_date: revision.check_in_date,
    check_out_date: revision.check_out_date,
    arrival_hour: revision.arrival_hour ?? base.arrival_hour,
    guest_email: preserveStored(base.guest_email, revision.guest_email),
    guest_phone: preserveStored(base.guest_phone, revision.guest_phone),
    notes: preserveStored(base.notes, revision.notes),
    adults: revision.adults,
    children: revision.children,
    total_amount: revision.total_amount,
    currency: revision.currency,
    nightly_rates: revision.nightly_rates,
    revision_updated_at: revision.revision_updated_at ?? base.revision_updated_at,
    has_conflict: status === "confirmed" ? base.has_conflict : false,
    // A newly merged revision starts unacknowledged so it is acked after
    // the commit and stamped afterwards.
    acked_at: null,
  };
}

// ---------------------------------------------------------------------------
// Database rows
// ---------------------------------------------------------------------------

type BookingRow = {
  id: number;
  property_id: number;
  channex_booking_id: string;
  latest_revision_id: string;
  seen_revision_ids: string[];
  ota_name: string;
  ota_reservation_code: string | null;
  status: "confirmed" | "cancelled";
  last_revision_type: "new" | "modified" | "cancelled";
  check_in_date: string;
  check_out_date: string;
  arrival_hour: string | null;
  guest_name: string;
  guest_email: string | null;
  guest_phone: string | null;
  adults: number;
  children: number;
  total_amount: number;
  currency: string;
  nightly_rates: unknown;
  notes: string | null;
  has_conflict: boolean;
  revision_updated_at: string | null;
  acked_at: string | null;
  created_at: string | null;
  updated_at: string | null;
};

const BOOKING_SELECT_SQL = `SELECT id, property_id, channex_booking_id, latest_revision_id, seen_revision_ids,
  ota_name, ota_reservation_code, status, last_revision_type,
  check_in_date::text AS check_in_date, check_out_date::text AS check_out_date,
  arrival_hour, guest_name, guest_email, guest_phone,
  adults, children, total_amount::float8 AS total_amount, currency,
  nightly_rates, notes, has_conflict,
  revision_updated_at::text AS revision_updated_at, acked_at::text AS acked_at,
  created_at::text AS created_at, updated_at::text AS updated_at
FROM staycrew.cm_bookings b`;

function parseNightlyRates(value: unknown): { date: string; amount: number }[] {
  if (Array.isArray(value)) return value as { date: string; amount: number }[];
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed as { date: string; amount: number }[];
    } catch {
      return [];
    }
  }
  return [];
}

function toBookingRecord(row: BookingRow): BookingRecord {
  return {
    property_id: Number(row.property_id),
    channex_booking_id: row.channex_booking_id,
    latest_revision_id: row.latest_revision_id,
    seen_revision_ids: row.seen_revision_ids ?? [],
    ota_name: row.ota_name,
    ota_reservation_code: row.ota_reservation_code,
    status: row.status,
    last_revision_type: row.last_revision_type,
    check_in_date: row.check_in_date,
    check_out_date: row.check_out_date,
    arrival_hour: row.arrival_hour,
    guest_name: row.guest_name,
    guest_email: row.guest_email,
    guest_phone: row.guest_phone,
    adults: Number(row.adults),
    children: Number(row.children),
    total_amount: Number(row.total_amount),
    currency: row.currency,
    nightly_rates: parseNightlyRates(row.nightly_rates),
    notes: row.notes,
    has_conflict: Boolean(row.has_conflict),
    revision_updated_at: row.revision_updated_at,
    acked_at: row.acked_at,
  };
}

async function getBookingByChannexId(client: PoolClient, bookingId: string): Promise<BookingRecord | null> {
  const row = (await client.query(`${BOOKING_SELECT_SQL} WHERE channex_booking_id = $1`, [bookingId])).rows[0];
  return row ? toBookingRecord(row as BookingRow) : null;
}

async function getBookingsByProperty(client: PoolClient, propertyId: number): Promise<BookingRecord[]> {
  const rows = (await client.query(`${BOOKING_SELECT_SQL} WHERE property_id = $1`, [propertyId])).rows;
  return rows.map((row) => toBookingRecord(row as BookingRow));
}

async function getBlocks(client: PoolClient, propertyId: number): Promise<BlockRange[]> {
  const rows = (await client.query(
    `SELECT start_date::text AS start_date, end_date::text AS end_date FROM staycrew.cm_blocks WHERE property_id = $1`,
    [propertyId],
  )).rows;
  return rows.map((row) => ({ start_date: row.start_date, end_date: row.end_date }));
}

// ---------------------------------------------------------------------------
// Revision processing
// ---------------------------------------------------------------------------

type RevisionOutcome =
  | { kind: "ignored" }
  | {
    kind: "stored";
    booking: BookingRecord;
    needsAck: boolean;
    conflict: boolean;
    propertyId: number;
    window: { from: string; to: string } | null;
  }
  | { kind: "out_of_order"; needsAck: boolean; conflict: false; propertyId: number; window: null };

type PropertyLookupRow = { property_id: number; channex_property_id: string | null; channex_room_type_id: string | null };

async function upsertBooking(client: PoolClient, booking: BookingRecord): Promise<void> {
  const params = [
    booking.property_id,
    booking.channex_booking_id,
    booking.latest_revision_id,
    booking.seen_revision_ids,
    booking.ota_name,
    booking.ota_reservation_code,
    booking.status,
    booking.last_revision_type,
    booking.check_in_date,
    booking.check_out_date,
    booking.arrival_hour,
    booking.guest_name,
    booking.guest_email,
    booking.guest_phone,
    booking.adults,
    booking.children,
    booking.total_amount,
    booking.currency,
    JSON.stringify(booking.nightly_rates),
    booking.notes,
    booking.has_conflict,
    booking.revision_updated_at,
    booking.acked_at,
  ];
  await client.query(
    `INSERT INTO staycrew.cm_bookings
      (property_id, channex_booking_id, latest_revision_id, seen_revision_ids, ota_name, ota_reservation_code,
       status, last_revision_type, check_in_date, check_out_date, arrival_hour, guest_name, guest_email,
       guest_phone, adults, children, total_amount, currency, nightly_rates, notes, has_conflict,
       revision_updated_at, acked_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
     ON CONFLICT (channex_booking_id) DO UPDATE SET
       property_id = EXCLUDED.property_id,
       latest_revision_id = EXCLUDED.latest_revision_id,
       seen_revision_ids = EXCLUDED.seen_revision_ids,
       ota_name = EXCLUDED.ota_name,
       ota_reservation_code = EXCLUDED.ota_reservation_code,
       status = EXCLUDED.status,
       last_revision_type = EXCLUDED.last_revision_type,
       check_in_date = EXCLUDED.check_in_date,
       check_out_date = EXCLUDED.check_out_date,
       arrival_hour = EXCLUDED.arrival_hour,
       guest_name = EXCLUDED.guest_name,
       guest_email = EXCLUDED.guest_email,
       guest_phone = EXCLUDED.guest_phone,
       adults = EXCLUDED.adults,
       children = EXCLUDED.children,
       total_amount = EXCLUDED.total_amount,
       currency = EXCLUDED.currency,
       nightly_rates = EXCLUDED.nightly_rates,
       notes = EXCLUDED.notes,
       has_conflict = EXCLUDED.has_conflict,
       revision_updated_at = EXCLUDED.revision_updated_at,
       acked_at = EXCLUDED.acked_at`,
    params,
  );
}

async function processRevision(
  db: PostgresDatabase,
  client: ChannexClient,
  actor: ChannelManagerActor,
  revision: BookingRevision,
): Promise<RevisionOutcome> {
  return withChannelManagerTransaction(db, async (clientTx) => {
    const property = (await clientTx.query(
      `SELECT property_id, channex_property_id, channex_room_type_id FROM staycrew.cm_properties WHERE channex_property_id = $1`,
      [revision.channex_property_id],
    )).rows[0] as PropertyLookupRow | undefined;
    if (!property) {
      // Unknown property: record an ignored-revision event and do NOT ack,
      // so another environment keeps its guest data.
      await recordCmEvent(clientTx, actor, {
        action: "ignored-revision",
        entityType: "revision",
        entityId: revision.revision_id,
        detail: { revision_id: revision.revision_id },
      });
      return { kind: "ignored" };
    }
    const existing = await getBookingByChannexId(clientTx, revision.booking_id);
    if (existing && existing.seen_revision_ids.includes(revision.revision_id)) {
      // Idempotent: already stored, ack only when the ack was never stamped.
      return {
        kind: "stored",
        booking: existing,
        needsAck: existing.acked_at === null,
        conflict: existing.has_conflict,
        propertyId: property.property_id,
        window: null,
      };
    }
    if (existing && isNewerRevision(existing.revision_updated_at, revision.revision_updated_at)) {
      // Out of order: record the revision id without overwriting newer state.
      await clientTx.query(
        `UPDATE staycrew.cm_bookings SET seen_revision_ids = seen_revision_ids || $1 WHERE channex_booking_id = $2`,
        [[revision.revision_id], revision.booking_id],
      );
      return { kind: "out_of_order", needsAck: existing.acked_at === null, conflict: false, propertyId: property.property_id, window: null };
    }
    const merged = mergeRevisionIntoBooking(existing, revision);
    if (!merged) {
      await clientTx.query(
        `UPDATE staycrew.cm_bookings SET seen_revision_ids = seen_revision_ids || $1 WHERE channex_booking_id = $2`,
        [[revision.revision_id], revision.booking_id],
      );
      return { kind: "out_of_order", needsAck: true, conflict: false, propertyId: property.property_id, window: null };
    }
    // Conflict re-evaluation over the property's bookings with this revision merged.
    if (!existing) merged.property_id = property.property_id;
    const all = await getBookingsByProperty(clientTx, property.property_id);
    const blocks = await getBlocks(clientTx, property.property_id);
    const byId = new Map<string, BookingRecord>();
    for (const booking of all) byId.set(booking.channex_booking_id, booking);
    byId.set(merged.channex_booking_id, merged);
    const confirmed = [...byId.values()].filter((booking) => booking.status === "confirmed");
    const flags = new Map<string, boolean>();
    for (const booking of confirmed) {
      const others = confirmed.filter((other) => other.channex_booking_id !== booking.channex_booking_id);
      flags.set(
        booking.channex_booking_id,
        hasConflict(
          { check_in_date: booking.check_in_date, check_out_date: booking.check_out_date },
          others.map((other) => ({ check_in_date: other.check_in_date, check_out_date: other.check_out_date })),
          blocks,
        ),
      );
    }
    // Persist the merged row with its re-evaluated conflict flag.
    merged.has_conflict = flags.get(merged.channex_booking_id) ?? false;
    await upsertBooking(clientTx, merged);
    // Re-evaluate the other bookings whose flag changed.
    for (const booking of all) {
      if (booking.channex_booking_id === merged.channex_booking_id) continue;
      const flag = flags.get(booking.channex_booking_id);
      if (flag !== undefined && flag !== booking.has_conflict) {
        await clientTx.query(`UPDATE staycrew.cm_bookings SET has_conflict = $1 WHERE channex_booking_id = $2`, [flag, booking.channex_booking_id]);
      }
    }
    await clientTx.query(`UPDATE staycrew.cm_properties SET ari_sync_pending = true WHERE property_id = $1`, [property.property_id]);
    await recordCmEvent(clientTx, actor, {
      action: "booking-revision",
      entityType: "booking",
      entityId: merged.channex_booking_id,
      propertyId: property.property_id,
      detail: {
        revision_id: revision.revision_id,
        booking_id: merged.channex_booking_id,
        status: merged.status,
        has_conflict: merged.has_conflict,
      },
    });
    // The affected window covers the old and the new dates.
    const ranges: { start: string; end: string }[] = [];
    if (existing) ranges.push({ start: existing.check_in_date, end: existing.check_out_date });
    ranges.push({ start: merged.check_in_date, end: merged.check_out_date });
    const window = affectedWindow(ranges);
    return {
      kind: "stored",
      booking: merged,
      needsAck: merged.acked_at === null,
      conflict: merged.has_conflict,
      propertyId: property.property_id,
      window,
    };
  });
}

// ---------------------------------------------------------------------------
// Sync orchestration
// ---------------------------------------------------------------------------

export type SyncBookingRevisionsOptions = { propertyId?: number };

export type SyncBookingRevisionsResult = {
  processed: number;
  acked: number;
  ignored: number;
  conflicts: number;
  pending_retried: number;
};

/** Sync authorization: admin, frontdesk and system actors (webhook, cron).
 * Every other role is refused. */
export function authorizeSyncActor(actor: ChannelManagerActor): void {
  if (actor.userId === null) return;
  authorizeChannelManagerActor(actor, ["admin", "frontdesk"]);
}

async function stampBookingAck(db: PostgresDatabase, bookingId: string): Promise<void> {
  await withChannelManagerTransaction(db, async (clientTx) => {
    await clientTx.query(`UPDATE staycrew.cm_bookings SET acked_at = now() WHERE channex_booking_id = $1`, [bookingId]);
  });
}

export async function pushAvailabilityForWindow(
  db: PostgresDatabase,
  client: ChannexClient,
  propertyId: number,
  window: { from: string; to: string },
): Promise<void> {
  const property = (await db.query(
    `SELECT channex_property_id, channex_room_type_id FROM staycrew.cm_properties WHERE property_id = $1`,
    [propertyId],
  )).rows[0] as { channex_property_id: string | null; channex_room_type_id: string | null } | undefined;
  if (!property || !property.channex_property_id || !property.channex_room_type_id) return;
  const stays = (await db.query(
    `SELECT check_in_date::text AS check_in_date, check_out_date::text AS check_out_date
     FROM staycrew.cm_bookings WHERE property_id = $1 AND status = 'confirmed'`,
    [propertyId],
  )).rows.map((row) => ({ check_in_date: row.check_in_date, check_out_date: row.check_out_date }));
  const blocks = (await db.query(
    `SELECT start_date::text AS start_date, end_date::text AS end_date FROM staycrew.cm_blocks WHERE property_id = $1`,
    [propertyId],
  )).rows.map((row) => ({ start_date: row.start_date, end_date: row.end_date }));
  const days = availabilityForDates(window.from, window.to, stays, blocks);
  const ranges = compactAvailability(days);
  try {
    await client.pushAvailability(ranges.map((range) => ({
      ...range,
      channex_property_id: property.channex_property_id!,
      channex_room_type_id: property.channex_room_type_id!,
    })));
  } catch (error) {
    if (!isChannexUpstreamError(error)) throw error;
    const message = sanitizeUpstreamMessage(error);
    await withChannelManagerTransaction(db, async (clientTx) => {
      await clientTx.query(
        `UPDATE staycrew.cm_properties SET ari_sync_pending = true, connection_status = 'sync_error', last_error = $1 WHERE property_id = $2`,
        [message, propertyId],
      );
    });
    return;
  }
  await withChannelManagerTransaction(db, async (clientTx) => {
    await clientTx.query(
      `UPDATE staycrew.cm_properties
       SET ari_sync_pending = false, connection_status = 'connected', last_synced_at = now(), last_error = NULL
       WHERE property_id = $1`,
      [propertyId],
    );
  });
}

// FR-12 retry: push the authoritative 365-day ARI for every connected
// property that is still pending.
export async function retryPendingAri(db: PostgresDatabase, client: ChannexClient): Promise<number> {
  const pending = (await db.query(
    `SELECT property_id FROM staycrew.cm_properties WHERE ari_sync_pending = true AND connection_status <> 'not_connected'`,
  )).rows;
  let attempted = 0;
  for (const row of pending) {
    attempted++;
    try {
      await pushFullAri(db, client, Number(row.property_id));
    } catch (error) {
      if (!isChannexUpstreamError(error)) throw error;
      const message = sanitizeUpstreamMessage(error);
      await withChannelManagerTransaction(db, async (clientTx) => {
        await clientTx.query(
          `UPDATE staycrew.cm_properties SET ari_sync_pending = true, connection_status = 'sync_error', last_error = $1 WHERE property_id = $2`,
          [message, row.property_id],
        );
      });
      continue;
    }
    await withChannelManagerTransaction(db, async (clientTx) => {
      await clientTx.query(
        `UPDATE staycrew.cm_properties SET ari_sync_pending = false, connection_status = 'connected', last_synced_at = now(), last_error = NULL WHERE property_id = $1`,
        [row.property_id],
      );
    });
  }
  return attempted;
}

export async function syncBookingRevisions(
  db: PostgresDatabase,
  client: ChannexClient,
  actor: ChannelManagerActor,
  options: SyncBookingRevisionsOptions = {},
): Promise<SyncBookingRevisionsResult> {
  authorizeSyncActor(actor);
  requireChannelManagerDatabase(db);
  let revisions = await client.fetchRevisionFeed();
  if (options.propertyId !== undefined) {
    const property = (await db.query(
      `SELECT channex_property_id FROM staycrew.cm_properties WHERE property_id = $1`,
      [options.propertyId],
    )).rows[0] as { channex_property_id: string } | undefined;
    if (!property) throw new ChannelManagerError("property_not_found");
    revisions = revisions.filter((revision) => revision.channex_property_id === property.channex_property_id);
  }
  const result: SyncBookingRevisionsResult = { processed: 0, acked: 0, ignored: 0, conflicts: 0, pending_retried: 0 };
  for (const revision of revisions) {
    const outcome = await processRevision(db, client, actor, revision);
    if (outcome.kind === "ignored") {
      result.ignored++;
      continue;
    }
    result.processed++;
    if (outcome.conflict) result.conflicts++;
    if (outcome.needsAck) {
      let acked = false;
      try {
        await client.ackRevision(revision.revision_id);
        acked = true;
        result.acked++;
      } catch {
        // A failed ACK must not roll back the committed booking.
      }
      if (acked) await stampBookingAck(db, revision.booking_id);
    }
    if (outcome.kind === "stored" && outcome.window) {
      await pushAvailabilityForWindow(db, client, outcome.propertyId, outcome.window);
    }
    await writeCmAudit(db, actor, "booking-revision", `Revision ${revision.revision_id} processed`);
  }
  // FR-12 retry: push the authoritative 365-day ARI for every connected
  // property that is still pending.
  result.pending_retried = await retryPendingAri(db, client);
  return result;
}

// ---------------------------------------------------------------------------
// Bookings list and detail
// ---------------------------------------------------------------------------

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Builds the bookings list query. Each WHERE condition receives the next
 * placeholder number (params.length + 1) so values bind in order. */
export function buildBookingListQuery(parsed: BookingsQuery): { sql: string; params: unknown[] } {
  const conditions: string[] = [];
  const params: unknown[] = [];
  const add = (build: (n: number) => { sql: string; values: unknown[] }) => {
    const n = params.length + 1;
    const { sql, values } = build(n);
    for (const value of values) params.push(value);
    conditions.push(sql);
  };
  if (parsed.propertyId !== undefined) {
    add((n) => ({ sql: `b.property_id = $${n}`, values: [parsed.propertyId] }));
  }
  if (parsed.status === "confirmed") {
    add(() => ({ sql: "b.status = 'confirmed' AND b.last_revision_type = 'new'", values: [] }));
  } else if (parsed.status === "modified") {
    add(() => ({ sql: "b.status = 'confirmed' AND b.last_revision_type = 'modified'", values: [] }));
  } else if (parsed.status === "cancelled") {
    add(() => ({ sql: "b.status = 'cancelled'", values: [] }));
  }
  if (parsed.window === "upcoming") {
    add(() => ({ sql: "b.check_in_date >= (now() AT TIME ZONE p.timezone)::date", values: [] }));
  } else if (parsed.window === "current") {
    add(() => ({ sql: "b.check_in_date <= (now() AT TIME ZONE p.timezone)::date AND (now() AT TIME ZONE p.timezone)::date < b.check_out_date", values: [] }));
  } else if (parsed.window === "checkouts") {
    add(() => ({ sql: "b.check_out_date = (now() AT TIME ZONE p.timezone)::date", values: [] }));
  }
  if (parsed.from !== undefined) {
    add((n) => ({ sql: `b.check_out_date > $${n}`, values: [parsed.from] }));
  }
  if (parsed.to !== undefined) {
    add((n) => ({ sql: `b.check_in_date <= $${n}`, values: [parsed.to] }));
  }
  if (parsed.q !== undefined) {
    const pattern = `%${escapeLikePattern(parsed.q)}%`;
    add((n) => ({
      sql: `(b.guest_name ILIKE $${n} ESCAPE '\\' OR b.ota_reservation_code ILIKE $${n} ESCAPE '\\')`,
      values: [pattern],
    }));
  }
  if (parsed.conflictOnly) {
    add(() => ({ sql: "b.has_conflict = true", values: [] }));
  }
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
  const sql = `SELECT b.id, b.property_id, sp.name AS property_name, b.guest_name, b.adults, b.children,
    b.ota_name, b.ota_reservation_code, b.status, b.last_revision_type,
    b.check_in_date::text AS check_in_date, b.check_out_date::text AS check_out_date,
    b.total_amount::float8 AS total_amount, b.currency, b.has_conflict
   FROM staycrew.cm_bookings b
   JOIN staycrew.properties sp ON sp.id = b.property_id
   JOIN staycrew.cm_properties p ON p.property_id = b.property_id${where}
   ORDER BY b.check_in_date, b.id`;
  return { sql, params };
}

export type BookingListItem = {
  id: number;
  property_id: number;
  property_name: string;
  guest_name: string;
  adults: number;
  children: number;
  ota_name: string;
  ota_reservation_code: string | null;
  status: string;
  last_revision_type: string;
  check_in_date: string;
  check_out_date: string;
  nights: number;
  total_amount: number;
  currency: string;
  has_conflict: boolean;
};

export type BookingListSummary = {
  connected_properties: number;
  total_properties: number;
  arrivals_next_14_days: number;
  conflicts: number;
};

export type BookingListSyncState = { last_synced_at: string | null; any_sync_error: boolean };

export type BookingsListResponse = {
  bookings: BookingListItem[];
  summary: BookingListSummary;
  sync: BookingListSyncState;
};

async function countRows(db: PostgresDatabase, sql: string): Promise<number> {
  const row = (await db.query(sql)).rows[0] as { n: string | number } | undefined;
  return Number(row?.n ?? 0);
}

async function getBookingListSummary(db: PostgresDatabase): Promise<{ summary: BookingListSummary; sync: BookingListSyncState }> {
  const total_properties = await countRows(db, `SELECT count(*) AS n FROM staycrew.properties`);
  const connected_properties = await countRows(db, `SELECT count(*) AS n FROM staycrew.cm_properties WHERE connection_status <> 'not_connected'`);
  const arrivals_next_14_days = await countRows(db, `SELECT count(*) AS n FROM staycrew.cm_bookings b JOIN staycrew.cm_properties p ON p.property_id = b.property_id
    WHERE b.status = 'confirmed'
      AND b.check_in_date >= (now() AT TIME ZONE p.timezone)::date
      AND b.check_in_date < ((now() AT TIME ZONE p.timezone)::date + 14)`);
  const conflicts = await countRows(db, `SELECT count(*) AS n FROM staycrew.cm_bookings WHERE has_conflict`);
  const sync_errors = await countRows(db, `SELECT count(*) AS n FROM staycrew.cm_properties WHERE connection_status = 'sync_error'`);
  const last = (await db.query(
    `SELECT last_synced_at::text AS last_synced_at FROM staycrew.cm_properties WHERE last_synced_at IS NOT NULL ORDER BY last_synced_at DESC LIMIT 1`,
  )).rows[0] as { last_synced_at: string } | undefined;
  return {
    summary: { connected_properties, total_properties, arrivals_next_14_days, conflicts },
    sync: { last_synced_at: last?.last_synced_at ?? null, any_sync_error: sync_errors > 0 },
  };
}

export async function listBookings(db: PostgresDatabase, query: unknown, actor: ChannelManagerActor): Promise<BookingsListResponse> {
  authorizeChannelManagerActor(actor, ["admin", "frontdesk"]);
  const parsed = parseInput(bookingsQuerySchema, query);
  requireChannelManagerDatabase(db);
  const { sql, params } = buildBookingListQuery(parsed);
  const rows = (await db.query(sql, params)).rows;
  const bookings: BookingListItem[] = rows.map((row) => ({
    id: Number(row.id),
    property_id: Number(row.property_id),
    property_name: row.property_name,
    guest_name: row.guest_name,
    adults: Number(row.adults),
    children: Number(row.children),
    ota_name: row.ota_name,
    ota_reservation_code: row.ota_reservation_code,
    status: row.status,
    last_revision_type: row.last_revision_type,
    check_in_date: row.check_in_date,
    check_out_date: row.check_out_date,
    nights: daysBetween(row.check_in_date, row.check_out_date),
    total_amount: Number(row.total_amount),
    currency: row.currency,
    has_conflict: Boolean(row.has_conflict),
  }));
  const { summary, sync } = await getBookingListSummary(db);
  return { bookings, summary, sync };
}

const BOOKING_DETAIL_SQL = `SELECT b.id, b.property_id, sp.name AS property_name, b.channex_booking_id,
  b.latest_revision_id, b.seen_revision_ids, b.ota_name, b.ota_reservation_code,
  b.status, b.last_revision_type,
  b.check_in_date::text AS check_in_date, b.check_out_date::text AS check_out_date,
  b.arrival_hour, b.guest_name, b.guest_email, b.guest_phone,
  b.adults, b.children, b.total_amount::float8 AS total_amount, b.currency,
  b.nightly_rates, b.notes, b.has_conflict,
  b.revision_updated_at::text AS revision_updated_at, b.acked_at::text AS acked_at,
  b.created_at::text AS created_at, b.updated_at::text AS updated_at
FROM staycrew.cm_bookings b
JOIN staycrew.properties sp ON sp.id = b.property_id
JOIN staycrew.cm_properties p ON p.property_id = b.property_id
WHERE b.id = $1`;

export async function getBookingDetail(db: PostgresDatabase, bookingId: unknown, actor: ChannelManagerActor) {
  authorizeChannelManagerActor(actor, ["admin", "frontdesk"]);
  const id = parseInput(idSchema, bookingId);
  requireChannelManagerDatabase(db);
  const row = (await db.query(BOOKING_DETAIL_SQL, [id])).rows[0] as (BookingRow & { property_name: string }) | undefined;
  if (!row) throw new ChannelManagerError("booking_not_found");
  return {
    id: Number(row.id),
    property_id: Number(row.property_id),
    property_name: row.property_name,
    channex_booking_id: row.channex_booking_id,
    latest_revision_id: row.latest_revision_id,
    seen_revision_ids: row.seen_revision_ids ?? [],
    ota_name: row.ota_name,
    ota_reservation_code: row.ota_reservation_code,
    status: row.status,
    last_revision_type: row.last_revision_type,
    check_in_date: row.check_in_date,
    check_out_date: row.check_out_date,
    arrival_hour: row.arrival_hour,
    guest_name: row.guest_name,
    guest_email: row.guest_email,
    guest_phone: row.guest_phone,
    adults: Number(row.adults),
    children: Number(row.children),
    total_amount: Number(row.total_amount),
    currency: row.currency,
    nightly_rates: parseNightlyRates(row.nightly_rates),
    notes: row.notes,
    has_conflict: Boolean(row.has_conflict),
    revision_updated_at: row.revision_updated_at,
    acked_at: row.acked_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
