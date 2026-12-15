// Property Channel Manager operations (FR-04..FR-08, FR-20). Channex HTTP
// calls (createProperty, registerWebhook, createOneTimeToken, pushAvailability,
// pushRestrictions) happen outside the PostgreSQL transaction.

import type { PostgresDatabase } from "../../db/postgres.ts";
import { isUniqueViolation } from "../../db/errors.ts";
import {
  availabilityForDates,
  compactAvailability,
  compactRestrictions,
  effectiveAriForRange,
  resyncWindow,
  todayInTimezone,
} from "./availability.ts";
import {
  buildIframeUrl,
  isChannexUpstreamError,
  sanitizeUpstreamMessage,
  type ChannexClient,
  type CreatedProperty,
} from "./channex-client.ts";
import { ChannelManagerError } from "./errors.ts";
import {
  authorizeChannelManagerActor,
  parseInput,
  idSchema,
  propertySettingsInputSchema,
  connectInputSchema,
  webhookInputSchema,
  type ChannelManagerActor,
  type ConnectInput,
  type PropertySettingsInput,
  type WebhookInput,
} from "./types.ts";
import { recordCmEvent, writeCmAudit } from "./events.ts";
import { requireChannelManagerDatabase, withChannelManagerTransaction } from "./transaction.ts";

export type ChannelProperty = {
  property_id: number;
  name: string;
  address: string;
  currency: string;
  timezone: string;
  base_rate: number;
  default_min_stay: number;
  check_in_time: string;
  check_out_time: string;
  channex_property_id: string | null;
  channex_room_type_id: string | null;
  channex_rate_plan_id: string | null;
  channex_webhook_id: string | null;
  connection_status: "not_connected" | "connected" | "sync_error";
  ari_sync_pending: boolean;
  last_synced_at: string | null;
  last_error: string | null;
};

type PropertyConfigRow = {
  property_id: number;
  name: string;
  address: string;
  currency: string;
  timezone: string;
  base_rate: number;
  default_min_stay: number;
  check_in_time: string;
  check_out_time: string;
  channex_property_id: string | null;
  channex_room_type_id: string | null;
  channex_rate_plan_id: string | null;
  channex_webhook_id: string | null;
  connection_status: string;
  ari_sync_pending: boolean;
  last_synced_at: string | null;
  last_error: string | null;
};

const PROPERTY_CONFIG_SQL = `SELECT p.id AS property_id, p.name, p.address,
  COALESCE(c.currency, 'AUD') AS currency,
  COALESCE(c.timezone, 'Australia/Sydney') AS timezone,
  COALESCE(c.base_rate, 150.00)::float8 AS base_rate,
  COALESCE(c.default_min_stay, 1)::float8 AS default_min_stay,
  COALESCE(c.check_in_time, '15:00') AS check_in_time,
  COALESCE(c.check_out_time, '10:00') AS check_out_time,
  c.channex_property_id, c.channex_room_type_id, c.channex_rate_plan_id, c.channex_webhook_id,
  COALESCE(c.connection_status, 'not_connected') AS connection_status,
  COALESCE(c.ari_sync_pending, false) AS ari_sync_pending,
  c.last_synced_at::text AS last_synced_at,
  c.last_error
 FROM staycrew.properties p
 LEFT JOIN staycrew.cm_properties c ON c.property_id = p.id`;

function toProperty(row: PropertyConfigRow): ChannelProperty {
  return {
    property_id: Number(row.property_id),
    name: row.name,
    address: row.address,
    currency: row.currency,
    timezone: row.timezone,
    base_rate: Number(row.base_rate),
    default_min_stay: Number(row.default_min_stay),
    check_in_time: row.check_in_time,
    check_out_time: row.check_out_time,
    channex_property_id: row.channex_property_id,
    channex_room_type_id: row.channex_room_type_id,
    channex_rate_plan_id: row.channex_rate_plan_id,
    channex_webhook_id: row.channex_webhook_id,
    connection_status: row.connection_status as ChannelProperty["connection_status"],
    ari_sync_pending: Boolean(row.ari_sync_pending),
    last_synced_at: row.last_synced_at,
    last_error: row.last_error,
  };
}

// A property counts as linked to Channex only when all three Channex ids are
// present and its status is not 'not_connected'. A 'sync_error' property is
// still linked, so Retry sync, the 365-day Resync, webhook registration and
// iframe token minting keep working for it.
function isChannexLinked(property: ChannelProperty): boolean {
  return property.connection_status !== "not_connected" &&
    property.channex_property_id !== null &&
    property.channex_room_type_id !== null &&
    property.channex_rate_plan_id !== null;
}

// Any Channex id stored for the property, whatever the status says.
function hasChannexIds(property: ChannelProperty): boolean {
  return property.channex_property_id !== null ||
    property.channex_room_type_id !== null ||
    property.channex_rate_plan_id !== null;
}

// The connect pre-check: the property must not be linked in any way.
function isAlreadyLinkedProperty(property: ChannelProperty): boolean {
  return hasChannexIds(property) || property.connection_status !== "not_connected";
}

type PropertyLinkRow = {
  connection_status: string;
  channex_property_id: string | null;
  channex_room_type_id: string | null;
  channex_rate_plan_id: string | null;
};

// Re-read inside the locked transaction: refuse when the row is already
// linked (the check outside the lock races).
function isAlreadyLinkedRow(row: PropertyLinkRow | undefined): boolean {
  if (!row) return false;
  return row.connection_status !== "not_connected" ||
    row.channex_property_id !== null ||
    row.channex_room_type_id !== null ||
    row.channex_rate_plan_id !== null;
}

// Admin-only operations run with a user actor; authorize already refused
// system actors.
function actorUserId(actor: ChannelManagerActor): number {
  if (actor.userId === null) throw new ChannelManagerError("channel_manager_unavailable");
  return actor.userId;
}

async function getPropertyConfig(db: PostgresDatabase, propertyId: number): Promise<ChannelProperty> {
  const row = (await db.query<PropertyConfigRow>(`${PROPERTY_CONFIG_SQL} WHERE p.id = $1`, [propertyId])).rows[0];
  if (!row) throw new ChannelManagerError("property_not_found");
  return toProperty(row);
}

export type ChannelPropertiesResponse = { properties: ChannelProperty[] };

export async function listChannelProperties(db: PostgresDatabase, actor: ChannelManagerActor): Promise<ChannelPropertiesResponse> {
  authorizeChannelManagerActor(actor, ["admin", "frontdesk"]);
  const rows = (await db.query<PropertyConfigRow>(`${PROPERTY_CONFIG_SQL} ORDER BY p.id`)).rows;
  return { properties: rows.map(toProperty) };
}

// ---------------------------------------------------------------------------
// Settings upsert: a property without a cm_properties row gets one, with the
// schema defaults for the columns that were not supplied.
// ---------------------------------------------------------------------------

const SETTINGS_COLUMNS = ["currency", "timezone", "base_rate", "default_min_stay", "check_in_time", "check_out_time"] as const;

function buildSettingsUpsert(parsed: PropertySettingsInput, updatedBy: number, propertyId: number) {
  const supplied = SETTINGS_COLUMNS.filter((column) => parsed[column] !== undefined);
  const params: unknown[] = [propertyId];
  const valuePlaceholders: string[] = [];
  for (const column of supplied) {
    valuePlaceholders.push(`$${params.length + 1}`);
    params.push(parsed[column]);
  }
  const updatedByPlaceholder = `$${params.length + 1}`;
  params.push(updatedBy);
  const assignments = [
    ...supplied.map((column, index) => `${column} = ${valuePlaceholders[index]}`),
    `updated_by = ${updatedByPlaceholder}`,
    "updated_at = clock_timestamp()",
  ];
  const sql = `INSERT INTO staycrew.cm_properties (property_id, ${supplied.join(", ")}, updated_by, updated_at)
    VALUES ($1, ${valuePlaceholders.join(", ")}, ${updatedByPlaceholder}, clock_timestamp())
    ON CONFLICT (property_id) DO UPDATE SET ${assignments.join(", ")}`;
  return { sql, params };
}

export async function updatePropertySettings(
  db: PostgresDatabase,
  propertyId: number,
  input: PropertySettingsInput,
  actor: ChannelManagerActor,
): Promise<number> {
  authorizeChannelManagerActor(actor, ["admin"]);
  const id = parseInput(idSchema, propertyId);
  const parsed = parseInput(propertySettingsInputSchema, input);
  requireChannelManagerDatabase(db);
  const updatedBy = actorUserId(actor);
  const result = await withChannelManagerTransaction(db, async (client) => {
    // The property must exist in staycrew.properties; the cm_properties row
    // may not exist yet, so the settings upsert creates it.
    const exists = (await client.query("SELECT id FROM staycrew.properties WHERE id = $1", [id])).rows[0];
    if (!exists) throw new ChannelManagerError("property_not_found");
    const { sql, params } = buildSettingsUpsert(parsed, updatedBy, id);
    await client.query(sql, params);
    await recordCmEvent(client, actor, {
      action: "update-property-settings",
      entityType: "property",
      entityId: id,
      detail: { property_id: id, ...parsed },
    });
    return id;
  });
  await writeCmAudit(db, actor, "update-property-settings", `Property ${id} settings updated`);
  return result;
}

export type ChannexEnv = { CHANNEX_WEBHOOK_SECRET?: string | null };

export type ConnectResult = { property_id: number; sync_pending: boolean };

export async function connectPropertyToChannex(
  db: PostgresDatabase,
  client: ChannexClient | null,
  propertyId: number,
  input: ConnectInput,
  actor: ChannelManagerActor,
  env: ChannexEnv,
): Promise<ConnectResult> {
  authorizeChannelManagerActor(actor, ["admin"]);
  const id = parseInput(idSchema, propertyId);
  const parsed = parseInput(connectInputSchema, input);
  if (!client) throw new ChannelManagerError("channex_unconfigured");
  requireChannelManagerDatabase(db);
  const property = await getPropertyConfig(db, id);
  if (isAlreadyLinkedProperty(property)) throw new ChannelManagerError("already_connected");
  if (parsed.mode === "link") {
    // The given Channex property id must not belong to another property.
    const dup = (await db.query("SELECT property_id FROM staycrew.cm_properties WHERE channex_property_id = $1", [parsed.channex_property_id])).rows[0];
    if (dup && Number(dup.property_id) !== id) throw new ChannelManagerError("already_connected");
  }
  let ids: CreatedProperty;
  if (parsed.mode === "create") {
    // "not already connected" is checked above, before createProperty, so no
    // Channex property is created needlessly.
    const created = await client.createProperty({
      title: property.name,
      currency: property.currency,
      timezone: property.timezone,
      address: property.address,
    });
    ids = created;
  } else {
    ids = {
      channex_property_id: parsed.channex_property_id,
      channex_room_type_id: parsed.channex_room_type_id,
      channex_rate_plan_id: parsed.channex_rate_plan_id,
    };
  }
  const updatedBy = actorUserId(actor);
  await withChannelManagerTransaction(db, async (clientTx) => {
    // Re-read the row inside the locked transaction before writing.
    const row = (await clientTx.query(
      "SELECT connection_status, channex_property_id, channex_room_type_id, channex_rate_plan_id FROM staycrew.cm_properties WHERE property_id = $1",
      [id],
    )).rows[0] as PropertyLinkRow | undefined;
    if (isAlreadyLinkedRow(row)) throw new ChannelManagerError("already_connected");
    const dup = (await clientTx.query("SELECT property_id FROM staycrew.cm_properties WHERE channex_property_id = $1", [ids.channex_property_id])).rows[0];
    if (dup && Number(dup.property_id) !== id) throw new ChannelManagerError("already_connected");
    try {
      await clientTx.query(
        `INSERT INTO staycrew.cm_properties (property_id, channex_property_id, channex_room_type_id, channex_rate_plan_id, connection_status, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, 'connected', $5, clock_timestamp())
         ON CONFLICT (property_id) DO UPDATE SET
           channex_property_id = $2,
           channex_room_type_id = $3,
           channex_rate_plan_id = $4,
           connection_status = 'connected',
           updated_by = $5,
           updated_at = clock_timestamp()`,
        [id, ids.channex_property_id, ids.channex_room_type_id, ids.channex_rate_plan_id, updatedBy],
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new ChannelManagerError("already_connected");
      throw error;
    }
    await recordCmEvent(clientTx, actor, {
      action: "connect-property",
      entityType: "property",
      entityId: id,
      detail: { property_id: id, mode: parsed.mode },
    });
  });
  await writeCmAudit(db, actor, "connect-property", `Property ${id} connected to Channex`);
  const callbackUrl = "callback_url" in parsed ? parsed.callback_url : undefined;
  if (callbackUrl) {
    const secret = env.CHANNEX_WEBHOOK_SECRET;
    if (secret) {
      const webhook = await client.registerWebhook({
        channex_property_id: ids.channex_property_id,
        callback_url: callbackUrl,
        secret,
      });
      await withChannelManagerTransaction(db, async (clientTx) => {
        await clientTx.query("UPDATE staycrew.cm_properties SET channex_webhook_id = $1 WHERE property_id = $2", [webhook.webhook_id, id]);
        await recordCmEvent(clientTx, actor, {
          action: "register-webhook",
          entityType: "property",
          entityId: id,
          detail: { property_id: id },
        });
      });
      await writeCmAudit(db, actor, "register-webhook", `Property ${id} webhook registered`);
    }
  }
  // 365-day full resync; the HTTP pushes happen outside the transaction.
  let syncPending = false;
  try {
    await pushFullAri(db, client, id);
    await withChannelManagerTransaction(db, async (clientTx) => {
      await clientTx.query(
        `UPDATE staycrew.cm_properties
         SET ari_sync_pending = false, connection_status = 'connected', last_synced_at = now(), last_error = NULL
         WHERE property_id = $1`,
        [id],
      );
      await recordCmEvent(clientTx, actor, {
        action: "resync",
        entityType: "property",
        entityId: id,
        detail: { property_id: id, ok: true },
      });
    });
  } catch (error) {
    if (!isChannexUpstreamError(error)) throw error;
    syncPending = true;
    const message = sanitizeUpstreamMessage(error, [env.CHANNEX_WEBHOOK_SECRET ?? ""]);
    await withChannelManagerTransaction(db, async (clientTx) => {
      await clientTx.query(
        `UPDATE staycrew.cm_properties SET ari_sync_pending = true, connection_status = 'sync_error', last_error = $1 WHERE property_id = $2`,
        [message, id],
      );
      await recordCmEvent(clientTx, actor, {
        action: "resync",
        entityType: "property",
        entityId: id,
        detail: { property_id: id, ok: false, last_error: message },
      });
    });
  }
  await writeCmAudit(db, actor, "resync", syncPending ? `Property ${id} resync failed` : `Property ${id} resync ok`);
  return { property_id: id, sync_pending: syncPending };
}

export async function registerPropertyWebhook(
  db: PostgresDatabase,
  client: ChannexClient | null,
  propertyId: number,
  input: WebhookInput,
  actor: ChannelManagerActor,
  secret: string,
): Promise<{ webhook_id: string }> {
  authorizeChannelManagerActor(actor, ["admin"]);
  const id = parseInput(idSchema, propertyId);
  const parsed = parseInput(webhookInputSchema, input);
  if (!client) throw new ChannelManagerError("channex_unconfigured");
  requireChannelManagerDatabase(db);
  const property = await getPropertyConfig(db, id);
  if (!isChannexLinked(property) || !property.channex_property_id) {
    throw new ChannelManagerError("property_not_connected");
  }
  const webhook = await client.registerWebhook({
    channex_property_id: property.channex_property_id,
    callback_url: parsed.callback_url,
    secret,
  });
  await withChannelManagerTransaction(db, async (clientTx) => {
    await clientTx.query("UPDATE staycrew.cm_properties SET channex_webhook_id = $1 WHERE property_id = $2", [webhook.webhook_id, id]);
    await recordCmEvent(clientTx, actor, {
      action: "register-webhook",
      entityType: "property",
      entityId: id,
      detail: { property_id: id },
    });
  });
  await writeCmAudit(db, actor, "register-webhook", `Property ${id} webhook registered`);
  return { webhook_id: webhook.webhook_id };
}

export async function createPropertyIframeToken(
  db: PostgresDatabase,
  client: ChannexClient | null,
  propertyId: number,
  actor: ChannelManagerActor,
): Promise<{ iframe_url: string }> {
  authorizeChannelManagerActor(actor, ["admin"]);
  const id = parseInput(idSchema, propertyId);
  if (!client) throw new ChannelManagerError("channex_unconfigured");
  requireChannelManagerDatabase(db);
  const property = await getPropertyConfig(db, id);
  if (!isChannexLinked(property) || !property.channex_property_id) {
    throw new ChannelManagerError("property_not_connected");
  }
  const token = await client.createOneTimeToken({
    channex_property_id: property.channex_property_id,
    username: actor.username,
  });
  const iframeUrl = buildIframeUrl(client.appUrl, token, property.channex_property_id);
  await withChannelManagerTransaction(db, async (clientTx) => {
    await recordCmEvent(clientTx, actor, {
      action: "iframe-token",
      entityType: "property",
      entityId: id,
      detail: { property_id: id },
    });
  });
  await writeCmAudit(db, actor, "iframe-token", `Property ${id} iframe token minted`);
  return { iframe_url: iframeUrl };
}

export type ResyncResult = { property_id: number; sync_pending: boolean };

export async function resyncPropertyAri(
  db: PostgresDatabase,
  client: ChannexClient | null,
  propertyId: number,
  actor: ChannelManagerActor,
): Promise<ResyncResult> {
  authorizeChannelManagerActor(actor, ["admin"]);
  const id = parseInput(idSchema, propertyId);
  if (!client) throw new ChannelManagerError("channex_unconfigured");
  requireChannelManagerDatabase(db);
  const property = await getPropertyConfig(db, id);
  if (!isChannexLinked(property) || !property.channex_property_id) {
    throw new ChannelManagerError("property_not_connected");
  }
  try {
    await pushFullAri(db, client, id);
    await withChannelManagerTransaction(db, async (clientTx) => {
      await clientTx.query(
        `UPDATE staycrew.cm_properties
         SET ari_sync_pending = false, connection_status = 'connected', last_synced_at = now(), last_error = NULL
         WHERE property_id = $1`,
        [id],
      );
      await recordCmEvent(clientTx, actor, {
        action: "resync",
        entityType: "property",
        entityId: id,
        detail: { property_id: id, ok: true },
      });
    });
    await writeCmAudit(db, actor, "resync", `Property ${id} resync ok`);
    return { property_id: id, sync_pending: false };
  } catch (error) {
    if (!isChannexUpstreamError(error)) throw error;
    const message = sanitizeUpstreamMessage(error);
    await withChannelManagerTransaction(db, async (clientTx) => {
      await clientTx.query(
        `UPDATE staycrew.cm_properties SET ari_sync_pending = true, connection_status = 'sync_error', last_error = $1 WHERE property_id = $2`,
        [message, id],
      );
      await recordCmEvent(clientTx, actor, {
        action: "resync",
        entityType: "property",
        entityId: id,
        detail: { property_id: id, ok: false, last_error: message },
      });
    });
    await writeCmAudit(db, actor, "resync", `Property ${id} resync failed`);
    return { property_id: id, sync_pending: true };
  }
}

// ---------------------------------------------------------------------------
// Full 365-day ARI push (FR-20, AC-11). Reusable by bookings.ts and calendar.ts.
// ---------------------------------------------------------------------------

type StayRow = { check_in_date: string; check_out_date: string };
type BlockRow = { start_date: string; end_date: string };
type AriDayRow = { ari_date: string; rate: number | null; min_stay_arrival: number | null; stop_sell: boolean };

export async function pushFullAri(db: PostgresDatabase, client: ChannexClient, propertyId: number): Promise<void> {
  const property = await getPropertyConfig(db, propertyId);
  if (!isChannexLinked(property)) throw new ChannelManagerError("property_not_connected");
  const today = todayInTimezone(property.timezone);
  const { from, to } = resyncWindow(today);
  const stays = (await db.query<StayRow>(
    `SELECT check_in_date::text AS check_in_date, check_out_date::text AS check_out_date
     FROM staycrew.cm_bookings WHERE property_id = $1 AND status = 'confirmed'`,
    [propertyId],
  )).rows.map((row) => ({ check_in_date: row.check_in_date, check_out_date: row.check_out_date }));
  const blocks = (await db.query<BlockRow>(
    `SELECT start_date::text AS start_date, end_date::text AS end_date
     FROM staycrew.cm_blocks WHERE property_id = $1`,
    [propertyId],
  )).rows.map((row) => ({ start_date: row.start_date, end_date: row.end_date }));
  const ariDays = (await db.query<AriDayRow>(
    `SELECT ari_date::text AS ari_date, rate::float8 AS rate, min_stay_arrival::float8 AS min_stay_arrival, stop_sell
     FROM staycrew.cm_ari_days WHERE property_id = $1`,
    [propertyId],
  )).rows.map((row) => ({
    date: row.ari_date,
    rate: row.rate,
    min_stay_arrival: row.min_stay_arrival,
    stop_sell: row.stop_sell,
  }));
  const availDays = availabilityForDates(from, to, stays, blocks).map((day) => ({ date: day.date, availability: day.availability }));
  const availabilityRanges = compactAvailability(availDays);
  const effective = effectiveAriForRange(from, to, ariDays, {
    base_rate: property.base_rate,
    default_min_stay: property.default_min_stay,
  });
  const restrictionRanges = compactRestrictions(effective);
  await client.pushAvailability(
    availabilityRanges.map((range) => ({
      ...range,
      channex_property_id: property.channex_property_id!,
      channex_room_type_id: property.channex_room_type_id!,
    })),
  );
  await client.pushRestrictions(
    restrictionRanges.map((range) => ({
      ...range,
      channex_property_id: property.channex_property_id!,
      channex_rate_plan_id: property.channex_rate_plan_id!,
    })),
  );
}
