import { describe, expect, it } from "vitest";
import { StocktakeError } from "./errors.ts";
import {
  countPhotoLifetimeDays,
  isCompleteJpeg,
  isCountPhotoExpired,
  uploadImage,
  validateImageBody,
  type ImageMetadataStore,
  type NewImageRecord,
} from "./images.ts";
import { createInMemoryImageStorage } from "./storage.ts";

/** A synthetic but structurally complete JPEG: SOI, APP0, SOF0, SOS, entropy
 * bytes and EOI. It is not renderable, only marker-complete. */
export function completeJpeg(extra: number[] = []): Buffer {
  return Buffer.from([
    0xff, 0xd8,                          // SOI
    0xff, 0xe0, 0x00, 0x10,              // APP0, length 16
    0x4a, 0x46, 0x49, 0x46, 0x00,        // "JFIF\0"
    0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b,              // SOF0, length 11
    0x08, 0x00, 0x08, 0x00, 0x08, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08,              // SOS, length 8
    0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x12, 0x34, 0xff, 0x00, 0x56,        // entropy data with byte stuffing
    ...extra,
    0xff, 0xd9,                          // EOI
  ]);
}

class RecordingStore implements ImageMetadataStore {
  records = new Map<number, NewImageRecord & { stored: boolean }>();
  calls: string[] = [];
  private next = 1;

  async insertImage(input: NewImageRecord): Promise<{ id: number; object_key: string }> {
    const id = this.next++;
    this.records.set(id, { ...input, stored: false });
    this.calls.push("insert");
    return { id, object_key: input.objectKey };
  }

  async markImageStored(id: number): Promise<void> {
    const record = this.records.get(id);
    if (!record) throw new Error("missing record");
    record.stored = true;
    this.calls.push("markStored");
  }
}

describe("complete JPEG validation", () => {
  it("accepts a marker-complete JPEG and rejects truncation at every tail", () => {
    const jpeg = completeJpeg();
    expect(isCompleteJpeg(jpeg)).toBe(true);
    expect(validateImageBody(jpeg).equals(jpeg)).toBe(true);
    for (const cut of [1, 2, 3, 8, 12]) {
      expect(isCompleteJpeg(jpeg.subarray(0, jpeg.length - cut))).toBe(false);
    }
  });

  it("rejects another content type and an empty body", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    for (const bytes of [png, Buffer.alloc(0)]) {
      let failure: unknown;
      try {
        validateImageBody(bytes);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(StocktakeError);
      expect((failure as StocktakeError).code).toBe("image_type");
    }
  });

  it("rejects trailing bytes after the final marker", () => {
    const withTrailing = Buffer.concat([completeJpeg(), Buffer.from([0x00])]);
    expect(isCompleteJpeg(withTrailing)).toBe(false);
  });

  it("rejects a body over four megabytes before parsing", () => {
    const oversized = Buffer.alloc(4 * 1024 * 1024 + 1, 0xff);
    let failure: unknown;
    try {
      validateImageBody(oversized);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(StocktakeError);
    expect((failure as StocktakeError).code).toBe("image_too_large");
  });
});

describe("image metadata lifecycle", () => {
  it("records metadata before the upload and marks it stored after", async () => {
    const store = new RecordingStore();
    const storage = createInMemoryImageStorage();
    const bytes = completeJpeg();
    const uploaded = await uploadImage(store, storage, {
      kind: "count_area", countId: 7, area: "right_shelf", requestLineId: null, itemId: null,
      bytes, createdBy: 3,
    });
    expect(store.calls).toEqual(["insert", "markStored"]);
    expect(store.records.get(uploaded.id)?.stored).toBe(true);
    expect(store.records.get(uploaded.id)?.objectKey).toBe(uploaded.object_key);
    expect(store.records.get(uploaded.id)?.bytes).toBe(bytes.length);
    expect(await storage.get(uploaded.object_key)).not.toBeNull();
  });

  it("keeps an interrupted upload discoverable for cleanup", async () => {
    const store = new RecordingStore();
    const storage = createInMemoryImageStorage();
    const failing = {
      async put(): Promise<void> { throw new Error("network down"); },
      get: storage.get,
      delete: storage.delete,
    };
    let failure: unknown;
    try {
      await uploadImage(store, failing, {
        kind: "count_area", countId: 7, area: "right_shelf", requestLineId: null, itemId: null,
        bytes: completeJpeg(), createdBy: 3,
      });
    } catch (error) {
      failure = error;
    }
    expect((failure as StocktakeError).code).toBe("image_storage_unavailable");
    const record = [...store.records.values()][0];
    expect(record).toBeDefined();
    expect(record.stored).toBe(false);
    expect(record.objectKey).toMatch(/^stocktake\/.+\.jpg$/);
    expect(store.calls).toEqual(["insert"]);
  });

  it("refuses missing storage before writing metadata", async () => {
    const store = new RecordingStore();
    let failure: unknown;
    try {
      await uploadImage(store, undefined, {
        kind: "item_photo", countId: null, area: null, requestLineId: null, itemId: 5,
        bytes: completeJpeg(), createdBy: 3,
      });
    } catch (error) {
      failure = error;
    }
    expect((failure as StocktakeError).code).toBe("image_storage_unavailable");
    expect(store.calls).toEqual([]);
  });
});

describe("count photo expiry", () => {
  it("expires at exactly the 90-day boundary", () => {
    expect(countPhotoLifetimeDays()).toBe(90);
    const now = Date.parse("2026-12-13T00:00:00.000Z");
    const cutoff = Date.parse("2026-09-14T00:00:00.000Z");
    expect(isCountPhotoExpired("2026-09-14T00:00:00.001Z", now)).toBe(false);
    expect(isCountPhotoExpired("2026-09-14T00:00:00.000Z", now)).toBe(true);
    expect(isCountPhotoExpired("2026-09-13T23:59:59.999Z", now)).toBe(true);
    expect(cutoff).toBe(now - 90 * 24 * 60 * 60 * 1000);
  });
});
