// Image checks and metadata lifecycle (tasks T12 and T13). A complete JPEG is
// validated before anything is stored. Metadata is recorded before the object
// upload, so an interrupted upload leaves a discoverable row for the clean-up
// job. Neither bytes nor storage credentials are ever logged.

import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { audit, actorLabel, type AuditInput } from "../../audit.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { StocktakeError, STOCKTAKE_ERROR_MESSAGE } from "./errors.ts";
import { changeDetail, recordEvent } from "./events.ts";
import { IMAGE_MAX_BYTES, randomObjectKey } from "./storage.ts";
import { withStocktakeTransaction } from "./transaction.ts";
import {
  authorizeActor,
  type Area,
  type EvidenceResponse,
  type ItemPhotoResponse,
  type Photo,
  type StocktakeActor,
  type StocktakeImageStorage,
} from "./types.ts";

export const IMAGE_CONTENT_TYPE = "image/jpeg" as const;

/** Count photos expire after 90 days (design §8, FR-36). */
export function countPhotoLifetimeDays(): number {
  return 90;
}

const COUNT_PHOTO_LIFETIME_MS = countPhotoLifetimeDays() * 24 * 60 * 60 * 1000;

export function isCountPhotoExpired(createdAt: string, nowMs = Date.now()): boolean {
  const created = Date.parse(createdAt);
  return Number.isFinite(created) && created <= nowMs - COUNT_PHOTO_LIFETIME_MS;
}

/** The one usable-photo rule shared by display and submission (T13, T16):
 * stored, attached, not deleted, purged or expired. `alias` names the
 * `staycrew.stocktake_images` relation in a query. */
export function usableCountPhotoCondition(alias = "image"): string {
  return `${alias}.stored_at IS NOT NULL
    AND ${alias}.attached_at IS NOT NULL
    AND ${alias}.deleted_at IS NULL
    AND ${alias}.purged_at IS NULL
    AND ${alias}.created_at > clock_timestamp() - interval '90 days'`;
}

export function expiredCountPhotoCondition(alias = "image"): string {
  return `${alias}.created_at <= clock_timestamp() - interval '90 days'`;
}

const FRAME_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

/** True only for a JPEG whose first marker is SOI, whose last marker is EOI
 * and whose segments fit inside the buffer. Entropy-coded bytes may contain
 * stuffed 0xFF 0x00 and restart markers. */
export function isCompleteJpeg(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let offset = 2;
  let sawFrame = false;
  let sawScan = false;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return false;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return false;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      return sawFrame && sawScan && offset === bytes.length;
    }
    if (marker === 0xd8) return false;
    if (marker === 0x01) continue;
    if (marker >= 0xd0 && marker <= 0xd7) return false;
    if (offset + 2 > bytes.length) return false;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) return false;
    if (FRAME_MARKERS.has(marker)) sawFrame = true;
    offset += length;
    if (marker === 0xda) {
      sawScan = true;
      let scan = offset;
      let nextMarker = -1;
      while (scan < bytes.length) {
        if (bytes[scan] !== 0xff) {
          scan++;
          continue;
        }
        let peek = scan + 1;
        while (peek < bytes.length && bytes[peek] === 0xff) peek++;
        if (peek >= bytes.length) return false;
        const next = bytes[peek];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          scan = peek + 1;
          continue;
        }
        nextMarker = peek - 1;
        break;
      }
      if (nextMarker < 0) return false;
      offset = nextMarker;
    }
  }
  return false;
}

/** Route and operation boundary: four megabytes and a complete JPEG. */
export function validateImageBody(body: unknown): Buffer {
  const bytes = Buffer.isBuffer(body)
    ? body
    : body instanceof Uint8Array
      ? Buffer.from(body)
      : null;
  if (!bytes || bytes.length === 0) throw new StocktakeError("image_type");
  if (bytes.length > IMAGE_MAX_BYTES) throw new StocktakeError("image_too_large");
  if (!isCompleteJpeg(bytes)) throw new StocktakeError("image_type");
  return bytes;
}

export type ImageKind = "count_area" | "order_evidence" | "item_photo";

export type NewImageRecord = {
  kind: ImageKind;
  countId: number | null;
  area: Area | null;
  requestLineId: number | null;
  itemId: number | null;
  objectKey: string;
  bytes: number;
  createdBy: number;
};

export type UploadedImage = { id: number; object_key: string };

/** The metadata side of the lifecycle. T13 supplies the PostgreSQL adapter. */
export interface ImageMetadataStore {
  insertImage(input: NewImageRecord): Promise<UploadedImage>;
  markImageStored(imageId: number): Promise<void>;
}

export type UploadImageInput = {
  kind: ImageKind;
  countId: number | null;
  area: Area | null;
  requestLineId: number | null;
  itemId: number | null;
  bytes: Buffer | Uint8Array;
  createdBy: number;
};

/** Records metadata before the upload, uploads, then marks the row stored.
 * A transport failure leaves the unstored row behind for the 24-hour clean-up
 * (design §8). Missing storage is refused before any row is written. */
export async function uploadImage(
  store: ImageMetadataStore,
  storage: StocktakeImageStorage | undefined,
  input: UploadImageInput,
): Promise<UploadedImage> {
  const bytes = validateImageBody(input.bytes);
  if (!storage) throw new StocktakeError("image_storage_unavailable");
  const objectKey = randomObjectKey();
  const record = await store.insertImage({
    kind: input.kind,
    countId: input.countId,
    area: input.area,
    requestLineId: input.requestLineId,
    itemId: input.itemId,
    objectKey,
    bytes: bytes.length,
    createdBy: input.createdBy,
  });
  try {
    await storage.put(record.object_key, bytes, IMAGE_CONTENT_TYPE);
  } catch {
    throw new StocktakeError("image_storage_unavailable");
  }
  try {
    await store.markImageStored(record.id);
  } catch {
    throw new StocktakeError("image_storage_unavailable");
  }
  return record;
}

/** PostgreSQL-backed metadata lifecycle used by the route operations. */
export function postgresImageMetadataStore(db: PostgresDatabase): ImageMetadataStore {
  return {
    async insertImage(input) {
      const row = (await db.query<{ id: number; object_key: string }>(
        `INSERT INTO staycrew.stocktake_images
           (kind, count_id, area, request_line_id, item_id, object_key, bytes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, object_key`,
        [
          input.kind,
          input.countId,
          input.area,
          input.requestLineId,
          input.itemId,
          input.objectKey,
          input.bytes,
          input.createdBy,
        ],
      )).rows[0];
      return { id: Number(row.id), object_key: row.object_key };
    },
    async markImageStored(imageId) {
      await db.query(
        `UPDATE staycrew.stocktake_images
         SET stored_at = clock_timestamp()
         WHERE id = $1 AND stored_at IS NULL`,
        [imageId],
      );
    },
  };
}

// ---------------------------------------------------------------------------
// Photo attachment, replacement, removal and protected reads (task T13).
// ---------------------------------------------------------------------------

type Queryable = {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

type CountPhotoRow = {
  image_id: number;
  area: Area;
  created_at: string;
  usable: boolean;
};

type AttachRow = {
  id: number;
  kind: ImageKind;
  count_id: number | null;
  area: Area | null;
  item_id: number | null;
  created_by: number;
  stored_at: string | null;
  attached_at: string | null;
  deleted_at: string | null;
  purged_at: string | null;
};

type ImageReadRow = AttachRow & {
  object_key: string;
  count_usable: boolean;
  current_item_image: number | null;
};

async function rows<T extends Record<string, unknown>>(
  source: Queryable,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  return (await source.query(text, values)).rows as T[];
}

function requireOpenCount(source: Queryable, countId: number): Promise<{ count_date: string }> {
  return rows<{ count_date: string; status: string }>(
    source,
    "SELECT count_date::text AS count_date, status FROM staycrew.stocktake_counts WHERE id = $1",
    [countId],
  ).then(([row]) => {
    if (!row) throw new StocktakeError("not_found");
    if (row.status === "submitted") throw new StocktakeError("count_submitted");
    if (row.status === "discarded") throw new StocktakeError("count_discarded");
    return { count_date: row.count_date };
  });
}

async function requireItem(source: Queryable, itemId: number): Promise<{ image_id: number | null }> {
  const row = (await rows<{ image_id: number | null }>(
    source,
    "SELECT image_id FROM staycrew.stocktake_items WHERE id = $1",
    [itemId],
  ))[0];
  if (!row) throw new StocktakeError("not_found");
  return { image_id: row.image_id === null ? null : Number(row.image_id) };
}

function verifyUploadedRow(
  row: AttachRow | undefined,
  expected: { kind: ImageKind; createdBy: number; countId?: number; area?: Area; itemId?: number },
): AttachRow {
  if (
    !row ||
    row.kind !== expected.kind ||
    row.created_by !== expected.createdBy ||
    row.stored_at === null ||
    row.deleted_at !== null ||
    row.purged_at !== null ||
    (expected.countId !== undefined && row.count_id !== expected.countId) ||
    (expected.area !== undefined && row.area !== expected.area) ||
    (expected.itemId !== undefined && row.item_id !== expected.itemId)
  ) {
    throw new StocktakeError("not_found");
  }
  return row;
}

async function writeAudit(
  db: PostgresDatabase,
  actor: StocktakeActor,
  action: string,
  detail: string,
): Promise<void> {
  if (actor.userId === null) return;
  const label = await actorLabel(db, actor.userId);
  audit({
    ...label,
    via: actor.via === "slack" ? "slack" : "web",
    action,
    outcome: "ok",
    detail,
  } satisfies AuditInput);
}

/** The count response list. An attached photo is usable only while the shared
 * predicate holds. Expired metadata stays visible as the "Photo deleted after
 * 90 days" notice, including after the clean-up job purges the object; an
 * explicitly removed photo that has not expired leaves the list entirely. */
export async function readCountPhotos(source: Queryable, countId: number): Promise<Photo[]> {
  const result = await rows<CountPhotoRow>(
    source,
    `SELECT img.id AS image_id, img.area, img.created_at,
            (${usableCountPhotoCondition("img")}) AS usable
     FROM staycrew.stocktake_images img
     WHERE img.kind = 'count_area' AND img.count_id = $1
       AND img.attached_at IS NOT NULL
       AND (img.deleted_at IS NULL OR ${expiredCountPhotoCondition("img")})
     ORDER BY img.created_at, img.id`,
    [countId],
  );
  return result.map((row) => ({
    image_id: row.usable ? row.image_id : null,
    area: row.area,
    taken_at: row.created_at,
    expired: !row.usable,
  }));
}

export async function uploadCountPhoto(
  db: PostgresDatabase,
  storage: StocktakeImageStorage | undefined,
  countId: number,
  area: Area,
  bytes: Buffer | Uint8Array,
  actor: StocktakeActor,
  metadataStore: ImageMetadataStore = postgresImageMetadataStore(db),
): Promise<{ photos: Photo[] }> {
  authorizeActor(actor, ["storekeeper"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  await requireOpenCount(db, countId);
  const uploaded = await uploadImage(metadataStore, storage, {
    kind: "count_area",
    countId,
    area,
    requestLineId: null,
    itemId: null,
    bytes,
    createdBy: actor.userId,
  });

  const outcome = await withStocktakeTransaction(db, async (client) => {
    await requireOpenCount(client, countId);
    const row = (await rows<AttachRow>(
      client,
      "SELECT id, kind, count_id, area, item_id, created_by, stored_at, attached_at, deleted_at, purged_at FROM staycrew.stocktake_images WHERE id = $1",
      [uploaded.id],
    ))[0];
    verifyUploadedRow(row, { kind: "count_area", createdBy: actor.userId, countId, area });
    await client.query(
      "UPDATE staycrew.stocktake_images SET attached_at = clock_timestamp() WHERE id = $1 AND attached_at IS NULL",
      [uploaded.id],
    );
    await recordEvent(client, actor, {
      action: "attach-count-photo",
      entityType: "count",
      entityId: countId,
      detail: changeDetail(null, { image_id: uploaded.id, area }),
    });
    return { photos: await readCountPhotos(client, countId) };
  });
  await writeAudit(db, actor, "attach-count-photo", `count #${countId} image #${uploaded.id}`);
  return outcome;
}

export async function removeCountPhoto(
  db: PostgresDatabase,
  countId: number,
  imageId: number,
  actor: StocktakeActor,
): Promise<{ photos: Photo[] }> {
  authorizeActor(actor, ["storekeeper"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const outcome = await withStocktakeTransaction(db, async (client) => {
    await requireOpenCount(client, countId);
    const row = (await rows<{ attached_at: string | null; deleted_at: string | null; area: Area }>(
      client,
      `SELECT attached_at, deleted_at, area
       FROM staycrew.stocktake_images
       WHERE id = $1 AND kind = 'count_area' AND count_id = $2`,
      [imageId, countId],
    ))[0];
    if (!row || row.attached_at === null) throw new StocktakeError("not_found");
    let changed = false;
    if (row.deleted_at === null) {
      await client.query(
        "UPDATE staycrew.stocktake_images SET deleted_at = clock_timestamp() WHERE id = $1",
        [imageId],
      );
      await recordEvent(client, actor, {
        action: "remove-count-photo",
        entityType: "count",
        entityId: countId,
        detail: changeDetail({ image_id: imageId, area: row.area }, { deleted_at: "set" }),
      });
      changed = true;
    }
    return { photos: await readCountPhotos(client, countId), changed };
  });
  if (outcome.changed) await writeAudit(db, actor, "remove-count-photo", `count #${countId} image #${imageId}`);
  return { photos: outcome.photos };
}

export async function uploadItemPhoto(
  db: PostgresDatabase,
  storage: StocktakeImageStorage | undefined,
  itemId: number,
  bytes: Buffer | Uint8Array,
  actor: StocktakeActor,
  metadataStore: ImageMetadataStore = postgresImageMetadataStore(db),
): Promise<ItemPhotoResponse> {
  authorizeActor(actor, ["admin"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  await requireItem(db, itemId);
  const uploaded = await uploadImage(metadataStore, storage, {
    kind: "item_photo",
    countId: null,
    area: null,
    requestLineId: null,
    itemId,
    bytes,
    createdBy: actor.userId,
  });

  const outcome = await withStocktakeTransaction(db, async (client) => {
    const item = (await rows<{ image_id: number | null }>(
      client,
      "SELECT image_id FROM staycrew.stocktake_items WHERE id = $1 FOR UPDATE",
      [itemId],
    ))[0];
    if (!item) throw new StocktakeError("not_found");
    const row = (await rows<AttachRow>(
      client,
      "SELECT id, kind, count_id, area, item_id, created_by, stored_at, attached_at, deleted_at, purged_at FROM staycrew.stocktake_images WHERE id = $1",
      [uploaded.id],
    ))[0];
    verifyUploadedRow(row, { kind: "item_photo", createdBy: actor.userId, itemId });
    const previous = item.image_id === null ? null : Number(item.image_id);
    if (previous !== null && previous !== uploaded.id) {
      // Revoke the old address inside the replacement transaction (design §8).
      await client.query(
        "UPDATE staycrew.stocktake_images SET deleted_at = clock_timestamp() WHERE id = $1 AND deleted_at IS NULL",
        [previous],
      );
    }
    await client.query(
      "UPDATE staycrew.stocktake_images SET attached_at = clock_timestamp() WHERE id = $1 AND attached_at IS NULL",
      [uploaded.id],
    );
    await client.query(
      "UPDATE staycrew.stocktake_items SET image_id = $2 WHERE id = $1",
      [itemId, uploaded.id],
    );
    await recordEvent(client, actor, {
      action: "set-item-photo",
      entityType: "item",
      entityId: itemId,
      detail: changeDetail(
        { image_id: previous },
        { image_id: uploaded.id },
      ),
    });
    return { image_id: uploaded.id };
  });
  await writeAudit(db, actor, "set-item-photo", `item #${itemId} image #${uploaded.id}`);
  return outcome;
}

export async function removeItemPhoto(
  db: PostgresDatabase,
  itemId: number,
  actor: StocktakeActor,
): Promise<ItemPhotoResponse> {
  authorizeActor(actor, ["admin"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const item = (await rows<{ image_id: number | null }>(
      client,
      "SELECT image_id FROM staycrew.stocktake_items WHERE id = $1 FOR UPDATE",
      [itemId],
    ))[0];
    if (!item) throw new StocktakeError("not_found");
    const previous = item.image_id === null ? null : Number(item.image_id);
    if (previous === null) return { image_id: null, changed: false };
    await client.query(
      "UPDATE staycrew.stocktake_images SET deleted_at = clock_timestamp() WHERE id = $1 AND deleted_at IS NULL",
      [previous],
    );
    await client.query("UPDATE staycrew.stocktake_items SET image_id = NULL WHERE id = $1", [itemId]);
    await recordEvent(client, actor, {
      action: "remove-item-photo",
      entityType: "item",
      entityId: itemId,
      detail: changeDetail({ image_id: previous }, { image_id: null }),
    });
    return { image_id: null, changed: true };
  });
  if (outcome.changed) await writeAudit(db, actor, "remove-item-photo", `item #${itemId}`);
  return { image_id: null };
}

export type ReadImageResult = {
  bytes: Buffer;
  contentType: typeof IMAGE_CONTENT_TYPE;
  cacheControl: "private, no-store" | "private, no-cache";
  etag: string | null;
};

/** Every image request is authorized first. Usability is rechecked on each
 * call, including an ETag revalidation, so a cached item photo cannot receive
 * 304 after replacement, removal or loss of access. */
export async function readImage(
  db: PostgresDatabase,
  storage: StocktakeImageStorage | undefined,
  imageId: number,
  actor: StocktakeActor,
): Promise<ReadImageResult> {
  authorizeActor(actor, ["admin", "storekeeper", "purchasing"]);
  if (!storage) throw new StocktakeError("image_storage_unavailable");
  const row = (await rows<ImageReadRow>(
    db,
    `SELECT img.id, img.kind, img.count_id, img.area, img.item_id, img.created_by,
            img.stored_at, img.attached_at, img.deleted_at, img.purged_at,
            img.object_key,
            (${usableCountPhotoCondition("img")}) AS count_usable,
            item.image_id AS current_item_image
     FROM staycrew.stocktake_images img
     LEFT JOIN staycrew.stocktake_items item ON item.id = img.item_id
     WHERE img.id = $1`,
    [imageId],
  ))[0];
  const usable = row !== undefined &&
    row.stored_at !== null &&
    row.attached_at !== null &&
    row.deleted_at === null &&
    row.purged_at === null &&
    (row.kind !== "count_area" || row.count_usable === true) &&
    (row.kind !== "item_photo" ||
      (row.item_id !== null && row.current_item_image !== null && Number(row.current_item_image) === row.id));
  if (!row || !usable) throw new StocktakeError("not_found");

  const object = await storage.get(row.object_key);
  if (!object) throw new StocktakeError("not_found");
  const isItemPhoto = row.kind === "item_photo";
  return {
    bytes: object.bytes,
    contentType: IMAGE_CONTENT_TYPE,
    cacheControl: isItemPhoto ? "private, no-cache" : "private, no-store",
    etag: isItemPhoto ? `"${createHash("sha256").update(object.bytes).digest("hex")}"` : null,
  };
}

/** The shared image upload paths whose parser-level 413 and 415 failures must
 * still use the contract body. Applied by the route modules that own uploads. */
const IMAGE_UPLOAD_PATH = /\/(?:items\/\d+\/photo|counts\/\d+\/photos|requests\/\d+\/lines\/\d+\/evidence)$/;

export function isImageUploadRequest(url: string): boolean {
  return IMAGE_UPLOAD_PATH.test(url.split("?")[0]);
}

export function registerImageUploadErrorHandler(app: FastifyInstance): void {
  app.addHook("preParsing", async (request, reply, payload) => {
    if (request.method !== "POST" || !isImageUploadRequest(request.url)) return payload;
    const contentType = request.headers["content-type"];
    const mediaType = typeof contentType === "string"
      ? contentType.split(";")[0].trim().toLowerCase()
      : "";
    if (mediaType !== IMAGE_CONTENT_TYPE) {
      const failure = new StocktakeError("image_type");
      await reply.code(415).send({ error: STOCKTAKE_ERROR_MESSAGE[failure.code], code: failure.code });
      return payload;
    }
    const lengthHeader = request.headers["content-length"];
    const length = typeof lengthHeader === "string" ? Number(lengthHeader) : 0;
    if (Number.isFinite(length) && length > IMAGE_MAX_BYTES) {
      const failure = new StocktakeError("image_too_large");
      await reply.code(413).send({ error: STOCKTAKE_ERROR_MESSAGE[failure.code], code: failure.code });
    }
    return payload;
  });
}

async function requireAdjustableLine(source: Queryable, requestId: number, lineId: number): Promise<void> {
  const request = (await rows<{ status: string }>(
    source,
    "SELECT status FROM staycrew.stocktake_requests WHERE id = $1",
    [requestId],
  ))[0];
  if (!request) throw new StocktakeError("not_found");
  if (request.status !== "incoming") throw new StocktakeError("not_incoming", { status: request.status });
  const line = (await rows<{ drop_reason: string | null; received: number | null; confirmed: number | null }>(
    source,
    "SELECT drop_reason, received, confirmed FROM staycrew.stocktake_request_lines WHERE id = $1 AND request_id = $2",
    [lineId, requestId],
  ))[0];
  if (!line) throw new StocktakeError("not_found");
  if (line.drop_reason !== null || line.received !== null || line.confirmed === 0) {
    throw new StocktakeError("line_finished", { line_ids: [lineId] });
  }
}

/** Evidence is uploaded before the lock and attached by the adjustment that
 * uses it (design §8). It stays hidden until then. */
export async function uploadEvidence(
  db: PostgresDatabase,
  storage: StocktakeImageStorage | undefined,
  requestId: number,
  lineId: number,
  bytes: Buffer | Uint8Array,
  actor: StocktakeActor,
  metadataStore: ImageMetadataStore = postgresImageMetadataStore(db),
): Promise<EvidenceResponse> {
  authorizeActor(actor, ["purchasing"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  await requireAdjustableLine(db, requestId, lineId);
  const uploaded = await uploadImage(metadataStore, storage, {
    kind: "order_evidence",
    countId: null,
    area: null,
    requestLineId: lineId,
    itemId: null,
    bytes,
    createdBy: actor.userId,
  });
  return { image_id: uploaded.id };
}
