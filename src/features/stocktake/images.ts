// Image checks and metadata lifecycle (tasks T12 and T13). A complete JPEG is
// validated before anything is stored. Metadata is recorded before the object
// upload, so an interrupted upload leaves a discoverable row for the clean-up
// job. Neither bytes nor storage credentials are ever logged.

import type { PostgresDatabase } from "../../db/postgres.ts";
import { StocktakeError } from "./errors.ts";
import { IMAGE_MAX_BYTES, randomObjectKey } from "./storage.ts";
import type { Area, StocktakeImageStorage } from "./types.ts";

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
