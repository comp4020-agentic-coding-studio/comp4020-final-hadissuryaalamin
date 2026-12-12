import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildApp } from "../../src/build-app.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../src/auth/session.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import {
  postgresImageMetadataStore,
  uploadCountPhoto,
  type ImageMetadataStore,
} from "../../src/features/stocktake/images.ts";
import { StocktakeError } from "../../src/features/stocktake/errors.ts";
import type { StocktakeActor } from "../../src/features/stocktake/types.ts";
import { createInMemoryImageStorage } from "../../src/features/stocktake/storage.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);
const storage = createInMemoryImageStorage();

let app: ReturnType<typeof buildApp>;

/** Marker-complete synthetic JPEG; it is not renderable, only structurally valid. */
function jpeg(): Buffer {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b,
    0x08, 0x00, 0x08, 0x00, 0x08, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08,
    0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x12, 0x34, 0xff, 0x00, 0x56,
    0xff, 0xd9,
  ]);
}

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-images-fixture-only";
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1"), appDatabase.query("SELECT 1")]);
  app = buildApp({ db: appDatabase, imageStorage: storage });
});

beforeEach(async () => {
  await fixture.reset();
});

afterAll(async () => {
  await fixture.reset();
  await app.close();
  await Promise.all([owner.close(), runtime.close()]);
});

function cookie(userId: number, role: Role): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken({ user_id: userId, role }))}`;
}

function actor(userId: number, role: Role = "storekeeper"): StocktakeActor {
  return { userId, role, via: "web" };
}

async function openCount(): Promise<{ countId: number; userId: number; headers: Record<string, string> }> {
  const userId = await fixture.user("storekeeper");
  const countId = await fixture.count({ status: "open", started_by: userId });
  return { countId, userId, headers: { cookie: cookie(userId, "storekeeper") } };
}

async function admin(): Promise<{ userId: number; headers: Record<string, string> }> {
  const userId = await fixture.user("admin");
  return { userId, headers: { cookie: cookie(userId, "admin") } };
}

async function imageRow(imageId: number): Promise<Record<string, unknown>> {
  return (await owner.query("SELECT * FROM staycrew.stocktake_images WHERE id = $1", [imageId])).rows[0];
}

describe("normal route access", () => {
  it("401s a signed-out image request and 403s a Cleaner", async () => {
    const { countId } = await openCount();
    const imageId = await fixture.image({ kind: "count_area", count_id: countId, attached_at: new Date().toISOString(), stored_at: new Date().toISOString() });
    expect((await app.inject({ method: "GET", url: `/api/stocktake/images/${imageId}` })).statusCode).toBe(401);
    const cleaner = await fixture.user("cleaner");
    expect((await app.inject({
      method: "GET", url: `/api/stocktake/images/${imageId}`, headers: { cookie: cookie(cleaner, "cleaner") },
    })).statusCode).toBe(403);
  });

  it("refuses uploads from the wrong role", async () => {
    const { countId } = await openCount();
    const adminUser = await admin();
    const response = await app.inject({
      method: "POST",
      url: `/api/stocktake/counts/${countId}/photos?area=right_shelf`,
      headers: { ...adminUser.headers, "content-type": "image/jpeg" },
      payload: jpeg(),
    });
    expect(response.statusCode).toBe(403);
  });

  it("shapes oversize, wrong-type and truncated image failures with contract codes", async () => {
    const { countId, headers } = await openCount();
    const url = `/api/stocktake/counts/${countId}/photos?area=right_shelf`;
    const oversize = await app.inject({
      method: "POST", url, headers: { ...headers, "content-type": "image/jpeg" },
      payload: Buffer.alloc(4 * 1024 * 1024 + 1),
    });
    expect(oversize.statusCode).toBe(413);
    expect(oversize.json()).toEqual({ error: "The image is larger than 4 MB.", code: "image_too_large" });

    const wrongType = await app.inject({
      method: "POST", url, headers: { ...headers, "content-type": "text/plain" }, payload: "not an image",
    });
    expect(wrongType.statusCode).toBe(415);
    expect(wrongType.json()).toEqual({ error: "The image must be a complete JPEG.", code: "image_type" });

    const truncated = await app.inject({
      method: "POST", url, headers: { ...headers, "content-type": "image/jpeg" },
      payload: jpeg().subarray(0, jpeg().length - 2),
    });
    expect(truncated.statusCode).toBe(415);
    expect(truncated.json()).toEqual({ error: "The image must be a complete JPEG.", code: "image_type" });

    const badArea = await app.inject({
      method: "POST",
      url: `/api/stocktake/counts/${countId}/photos?area=floor`,
      headers: { ...headers, "content-type": "image/jpeg" },
      payload: jpeg(),
    });
    expect(badArea.statusCode).toBe(400);
    expect(badArea.json().code).toBe("invalid_input");
  });

  it("503s uploads and reads when storage is not injected", async () => {
    const { countId, headers } = await openCount();
    const imageId = await fixture.image({
      kind: "count_area", count_id: countId,
      stored_at: new Date().toISOString(), attached_at: new Date().toISOString(),
    });
    const noStorageDb = new PostgresDatabase(inject("postgresRuntimeUrl"));
    const noStorage = buildApp({ db: noStorageDb });
    try {
      const upload = await noStorage.inject({
        method: "POST",
        url: `/api/stocktake/counts/${countId}/photos?area=right_shelf`,
        headers: { ...headers, "content-type": "image/jpeg" },
        payload: jpeg(),
      });
      expect(upload.statusCode).toBe(503);
      expect(upload.json()).toMatchObject({ code: "image_storage_unavailable" });
      const read = await noStorage.inject({
        method: "GET", url: `/api/stocktake/images/${imageId}`, headers,
      });
      expect(read.statusCode).toBe(503);
      expect(read.json()).toMatchObject({ code: "image_storage_unavailable" });
    } finally {
      await noStorage.close();
    }
  });
});

describe("count-area photos", () => {
  it("uploads, displays and serves a usable photo, then revokes a removed one", async () => {
    const { countId, headers } = await openCount();
    const uploaded = await app.inject({
      method: "POST",
      url: `/api/stocktake/counts/${countId}/photos?area=right_shelf`,
      headers: { ...headers, "content-type": "image/jpeg" },
      payload: jpeg(),
    });
    expect(uploaded.statusCode).toBe(201);
    const photos = uploaded.json().photos;
    expect(photos).toHaveLength(1);
    expect(photos[0]).toMatchObject({ area: "right_shelf", expired: false });
    const imageId = photos[0].image_id as number;
    expect(imageId).toBeGreaterThan(0);

    const row = await imageRow(imageId);
    expect(row.stored_at).not.toBeNull();
    expect(row.attached_at).not.toBeNull();
    expect(row.object_key).toMatch(/^stocktake\/.+\.jpg$/);

    const detail = await app.inject({ method: "GET", url: `/api/stocktake/counts/${countId}`, headers });
    expect(detail.json().photos).toEqual(photos);

    const served = await app.inject({ method: "GET", url: `/api/stocktake/images/${imageId}`, headers });
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toBe("image/jpeg");
    expect(served.headers["cache-control"]).toBe("private, no-store");
    expect(served.rawPayload.equals(jpeg())).toBe(true);

    const removed = await app.inject({
      method: "DELETE", url: `/api/stocktake/counts/${countId}/photos/${imageId}`, headers,
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ photos: [] });
    expect((await app.inject({ method: "GET", url: `/api/stocktake/images/${imageId}`, headers })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/stocktake/counts/${countId}`, headers })).json().photos).toEqual([]);

    // Repeating the removal changes nothing and still returns the current list.
    const repeated = await app.inject({
      method: "DELETE", url: `/api/stocktake/counts/${countId}/photos/${imageId}`, headers,
    });
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json()).toEqual({ photos: [] });
  });

  it("refuses photos for a submitted count and keeps expiry metadata in history after purge", async () => {
    const submittingUser = await fixture.user("storekeeper");
    const countId = await fixture.count({
      status: "submitted", started_by: submittingUser, submitted_by: submittingUser,
      submitted_at: new Date().toISOString(),
    });
    const old = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString();
    const imageId = await fixture.image({
      kind: "count_area", count_id: countId, area: "left_shelf",
      created_at: old, stored_at: old, attached_at: old,
    });
    const headers = { cookie: cookie(submittingUser, "storekeeper") };

    const upload = await app.inject({
      method: "POST",
      url: `/api/stocktake/counts/${countId}/photos?area=right_shelf`,
      headers: { ...headers, "content-type": "image/jpeg" },
      payload: jpeg(),
    });
    expect(upload.statusCode).toBe(409);
    expect(upload.json().code).toBe("count_submitted");

    const history = await app.inject({ method: "GET", url: `/api/stocktake/counts/${countId}`, headers });
    expect(history.statusCode).toBe(200);
    expect(history.json().photos).toEqual([
      { image_id: null, area: "left_shelf", taken_at: old, expired: true },
    ]);
    expect((await app.inject({ method: "GET", url: `/api/stocktake/images/${imageId}`, headers })).statusCode).toBe(404);

    // The clean-up job's later purge marks deleted and purged; the expiry notice survives.
    await owner.query(
      "UPDATE staycrew.stocktake_images SET deleted_at = clock_timestamp(), purged_at = clock_timestamp() WHERE id = $1",
      [imageId],
    );
    const afterPurge = await app.inject({ method: "GET", url: `/api/stocktake/counts/${countId}`, headers });
    expect(afterPurge.json().photos).toEqual([
      { image_id: null, area: "left_shelf", taken_at: old, expired: true },
    ]);
  });

  it("refuses a photo that is not usable yet and one belonging to another count", async () => {
    const { countId, userId, headers } = await openCount();
    const otherCount = await fixture.count({ status: "submitted", started_by: userId });
    const unattached = await fixture.image({
      kind: "count_area", count_id: countId, stored_at: new Date().toISOString(),
    });
    const foreign = await fixture.image({
      kind: "count_area", count_id: otherCount, stored_at: new Date().toISOString(), attached_at: new Date().toISOString(),
    });
    const removeUnattached = await app.inject({
      method: "DELETE", url: `/api/stocktake/counts/${countId}/photos/${unattached}`, headers,
    });
    expect(removeUnattached.statusCode).toBe(404);
    const removeForeign = await app.inject({
      method: "DELETE", url: `/api/stocktake/counts/${countId}/photos/${foreign}`, headers,
    });
    expect(removeForeign.statusCode).toBe(404);
  });
});

describe("item photos", () => {
  it("uploads, serves and replaces a photo, revoking the old address immediately", async () => {
    const adminUser = await admin();
    const category = await fixture.category();
    const itemId = await fixture.item({ category_id: category });
    const first = await app.inject({
      method: "POST", url: `/api/stocktake/items/${itemId}/photo`,
      headers: { ...adminUser.headers, "content-type": "image/jpeg" }, payload: jpeg(),
    });
    expect(first.statusCode).toBe(201);
    const firstImageId = first.json().image_id as number;
    expect(firstImageId).toBeGreaterThan(0);

    const catalogue = await app.inject({ method: "GET", url: "/api/stocktake/catalogue", headers: adminUser.headers });
    expect(catalogue.json().items.find((item: { id: number }) => item.id === itemId).image_id).toBe(firstImageId);

    const served = await app.inject({ method: "GET", url: `/api/stocktake/images/${firstImageId}`, headers: adminUser.headers });
    expect(served.statusCode).toBe(200);
    expect(served.headers["cache-control"]).toBe("private, no-cache");
    const etag = served.headers.etag as string;
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    const cached = await app.inject({
      method: "GET", url: `/api/stocktake/images/${firstImageId}`,
      headers: { ...adminUser.headers, "if-none-match": etag },
    });
    expect(cached.statusCode).toBe(304);
    expect(cached.headers.etag).toBe(etag);

    const second = await app.inject({
      method: "POST", url: `/api/stocktake/items/${itemId}/photo`,
      headers: { ...adminUser.headers, "content-type": "image/jpeg" }, payload: jpeg(),
    });
    expect(second.statusCode).toBe(201);
    const secondImageId = second.json().image_id as number;
    expect(secondImageId).not.toBe(firstImageId);
    expect((await app.inject({ method: "GET", url: `/api/stocktake/images/${firstImageId}`, headers: adminUser.headers })).statusCode).toBe(404);
    expect((await app.inject({
      method: "GET", url: `/api/stocktake/images/${firstImageId}`,
      headers: { ...adminUser.headers, "if-none-match": etag },
    })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/stocktake/images/${secondImageId}`, headers: adminUser.headers })).statusCode).toBe(200);

    const removed = await app.inject({
      method: "DELETE", url: `/api/stocktake/items/${itemId}/photo`, headers: adminUser.headers,
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ image_id: null });
    expect((await app.inject({ method: "GET", url: `/api/stocktake/images/${secondImageId}`, headers: adminUser.headers })).statusCode).toBe(404);
  });

  it("keeps an item photo past the count-photo expiry window", async () => {
    const adminUser = await admin();
    const itemId = await fixture.item({ category_id: await fixture.category() });
    const old = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString();
    const imageId = await fixture.image({
      kind: "item_photo", item_id: itemId, created_at: old, stored_at: old, attached_at: old,
    });
    await owner.query("UPDATE staycrew.stocktake_items SET image_id = $2 WHERE id = $1", [itemId, imageId]);
    await storage.put(String((await imageRow(imageId)).object_key), jpeg(), "image/jpeg");
    const served = await app.inject({ method: "GET", url: `/api/stocktake/images/${imageId}`, headers: adminUser.headers });
    expect(served.statusCode).toBe(200);
  });

  it("refuses item-photo changes from the wrong role and unknown items", async () => {
    const storekeeper = await fixture.user("storekeeper");
    const itemId = await fixture.item({ category_id: await fixture.category() });
    const forbidden = await app.inject({
      method: "POST", url: `/api/stocktake/items/${itemId}/photo`,
      headers: { cookie: cookie(storekeeper, "storekeeper"), "content-type": "image/jpeg" }, payload: jpeg(),
    });
    expect(forbidden.statusCode).toBe(403);
    const adminUser = await admin();
    const missing = await app.inject({
      method: "POST", url: "/api/stocktake/items/999999/photo",
      headers: { ...adminUser.headers, "content-type": "image/jpeg" }, payload: jpeg(),
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe("attachment rechecks under the lock", () => {
  it("refuses an image whose metadata belongs to another person", async () => {
    const { countId, userId } = await openCount();
    const other = await fixture.user("storekeeper");
    const base = postgresImageMetadataStore(runtime);
    const spoofed: ImageMetadataStore = {
      insertImage: (input) => base.insertImage({ ...input, createdBy: other }),
      markImageStored: (imageId) => base.markImageStored(imageId),
    };
    let failure: unknown;
    try {
      await uploadCountPhoto(runtime, storage, countId, "right_shelf", jpeg(), actor(userId), spoofed);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(StocktakeError);
    expect((failure as StocktakeError).code).toBe("not_found");
    const rows = (await owner.query(
      "SELECT id, attached_at FROM staycrew.stocktake_images WHERE count_id = $1", [countId],
    )).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].attached_at).toBeNull();
  });

  it("refuses to attach after the count is submitted, leaving the row for cleanup", async () => {
    const { countId, userId } = await openCount();
    const base = postgresImageMetadataStore(runtime);
    let stateChanged = false;
    const racing: ImageMetadataStore = {
      insertImage: (input) => base.insertImage(input),
      async markImageStored(imageId) {
        await base.markImageStored(imageId);
        if (!stateChanged) {
          stateChanged = true;
          await owner.query(
            "UPDATE staycrew.stocktake_counts SET status = 'submitted', submitted_by = $2, submitted_at = clock_timestamp() WHERE id = $1",
            [countId, userId],
          );
        }
      },
    };
    let failure: unknown;
    try {
      await uploadCountPhoto(runtime, storage, countId, "right_shelf", jpeg(), actor(userId), racing);
    } catch (error) {
      failure = error;
    }
    expect((failure as StocktakeError).code).toBe("count_submitted");
    const rows = (await owner.query(
      "SELECT stored_at, attached_at, deleted_at FROM staycrew.stocktake_images WHERE count_id = $1", [countId],
    )).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].stored_at).not.toBeNull();
    expect(rows[0].attached_at).toBeNull();
    expect(rows[0].deleted_at).toBeNull();
  });
});
