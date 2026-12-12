import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildApp } from "../../src/build-app.ts";
import { createConnection } from "../../src/db/connection.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import { StocktakeError } from "../../src/features/stocktake/errors.ts";
import { purgeImages, PURGE_BATCH_LIMIT } from "../../src/features/stocktake/purge.ts";
import { uploadCountPhoto } from "../../src/features/stocktake/images.ts";
import { createInMemoryImageStorage } from "../../src/features/stocktake/storage.ts";
import type { StocktakeActor } from "../../src/features/stocktake/types.ts";
import type { AuditEvent } from "../../src/audit.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);
const storage = createInMemoryImageStorage();
const SECRET = "synthetic-purge-scheduler-secret";

let app: ReturnType<typeof buildApp>;

function jpeg(): Buffer {
  return Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x08, 0x00, 0x08, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9,
  ]);
}

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-purge-fixture-only";
  process.env.CRON_SECRET = SECRET;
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

function sign(timestamp: string, key = SECRET): Record<string, string> {
  return {
    "x-staycrew-timestamp": timestamp,
    "x-staycrew-signature": `v1=${createHmac("sha256", key).update(`staycrew:stocktake-purge:v1:${timestamp}`).digest("hex")}`,
  };
}

function signedNow(): Record<string, string> {
  return sign(String(Math.floor(Date.now() / 1000)));
}

async function imageRow(imageId: number): Promise<Record<string, unknown>> {
  return (await owner.query("SELECT * FROM staycrew.stocktake_images WHERE id = $1", [imageId])).rows[0];
}

async function storedImage(values: Record<string, unknown>): Promise<{ id: number; key: string; createdBy: number }> {
  const id = await fixture.image(values);
  const row = await imageRow(id);
  const key = String(row.object_key);
  await storage.put(key, jpeg(), "image/jpeg");
  return { id, key, createdBy: Number(row.created_by) };
}

describe("bounded purge", () => {
  it("deletes expired count photos, old unattached uploads and explicit removals, keeping protected images", async () => {
    const userId = await fixture.user("storekeeper");
    const countId = await fixture.count({ status: "open", started_by: userId });
    const old = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString();
    const recent = new Date().toISOString();

    const expiredCount = await storedImage({
      kind: "count_area", count_id: countId, area: "right_shelf",
      created_at: old, stored_at: old, attached_at: old, created_by: userId,
    });
    const freshCount = await storedImage({
      kind: "count_area", count_id: countId, area: "left_shelf",
      created_at: recent, stored_at: recent, attached_at: recent, created_by: userId,
    });
    const unattachedOld = await storedImage({
      kind: "count_area", count_id: countId, area: "middle_shelf",
      created_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      stored_at: new Date().toISOString(), created_by: userId,
    });
    const unattachedRecent = await storedImage({
      kind: "count_area", count_id: countId, area: "unpacked",
      created_at: new Date().toISOString(), stored_at: new Date().toISOString(), created_by: userId,
    });
    const removed = await storedImage({
      kind: "count_area", count_id: countId, area: "storage_right",
      created_at: recent, stored_at: recent, attached_at: recent,
      deleted_at: recent, created_by: userId,
    });

    const requestId = await fixture.request({ supplier_id: null, count_id: countId });
    const lineId = await fixture.requestLine(requestId, await fixture.item({ category_id: await fixture.category() }));
    const evidence = await storedImage({
      kind: "order_evidence", request_line_id: lineId,
      created_at: old, stored_at: old, attached_at: old, created_by: userId,
    });
    const photoItem = await fixture.item({ category_id: await fixture.category() });
    const currentItemPhoto = await storedImage({
      kind: "item_photo", item_id: photoItem,
      created_at: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString(),
      stored_at: old, attached_at: old, created_by: userId,
    });
    await owner.query("UPDATE staycrew.stocktake_items SET image_id = $2 WHERE id = $1", [photoItem, currentItemPhoto.id]);
    const replacedItemPhoto = await storedImage({
      kind: "item_photo", item_id: photoItem,
      created_at: old, stored_at: old, attached_at: old, deleted_at: recent, created_by: userId,
    });

    const events: AuditEvent[] = [];
    const result = await purgeImages(runtime, storage, { auditSink: (event) => events.push(event) });
    expect(result).toEqual({ deleted: 4, failed: 0, remaining: 0 });

    for (const purged of [expiredCount, unattachedOld, removed, replacedItemPhoto]) {
      const row = await imageRow(purged.id);
      expect(row.deleted_at).not.toBeNull();
      expect(row.purged_at).not.toBeNull();
      expect(await storage.get(purged.key)).toBeNull();
    }
    for (const kept of [freshCount, unattachedRecent, evidence, currentItemPhoto]) {
      const row = await imageRow(kept.id);
      expect(row.purged_at).toBeNull();
      expect(await storage.get(kept.key)).not.toBeNull();
    }
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor: "system",
      role: "system",
      action: "purge-stocktake-images",
      outcome: "ok",
      detail: "deleted 4, failed 0, remaining 0",
    });
  });

  it("limits a run to 100 objects and retries failures on the next run", async () => {
    const userId = await fixture.user("storekeeper");
    const countId = await fixture.count({ status: "open", started_by: userId });
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const stored = [];
    for (let index = 0; index < PURGE_BATCH_LIMIT + 5; index++) {
      stored.push(await storedImage({
        kind: "count_area", count_id: countId, area: "right_shelf",
        created_at: old, stored_at: old, created_by: userId,
      }));
    }
    const failingKeys = new Set(stored.slice(0, 2).map((image) => image.key));
    let recover = false;
    const flaky = {
      put: storage.put,
      get: storage.get,
      async delete(key: string): Promise<void> {
        if (!recover && failingKeys.has(key)) throw new StocktakeError("image_storage_unavailable");
        await storage.delete(key);
      },
    };

    const first = await purgeImages(runtime, flaky);
    expect(first.deleted).toBe(98);
    expect(first.failed).toBe(2);
    expect(first.remaining).toBe(7);
    const purgedAfterFirst = Number((await owner.query(
      "SELECT count(*) AS count FROM staycrew.stocktake_images WHERE purged_at IS NOT NULL",
    )).rows[0].count);
    expect(purgedAfterFirst).toBe(98);

    recover = true;
    const second = await purgeImages(runtime, flaky);
    expect(second).toEqual({ deleted: 7, failed: 0, remaining: 0 });
    const all = (await owner.query(
      "SELECT count(*) AS count FROM staycrew.stocktake_images WHERE purged_at IS NOT NULL",
    )).rows[0].count;
    expect(Number(all)).toBe(PURGE_BATCH_LIMIT + 5);
  });

  it("treats an already missing object as deleted", async () => {
    const userId = await fixture.user("storekeeper");
    const countId = await fixture.count({ status: "open", started_by: userId });
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const image = await storedImage({
      kind: "count_area", count_id: countId, area: "left_shelf",
      created_at: old, stored_at: old, created_by: userId,
    });
    await storage.delete(image.key);
    const result = await purgeImages(runtime, storage);
    expect(result).toEqual({ deleted: 1, failed: 0, remaining: 0 });
    expect((await imageRow(image.id)).purged_at).not.toBeNull();
  });

  it("prevents an image marked for cleanup from being attached during the run", async () => {
    const userId = await fixture.user("storekeeper");
    const countId = await fixture.count({ status: "open", started_by: userId });
    const target = await storedImage({
      kind: "count_area", count_id: countId, area: "right_shelf",
      created_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      stored_at: new Date().toISOString(), created_by: userId,
    });
    const actor: StocktakeActor = { userId, role: "storekeeper", via: "web" };
    let raceError: unknown;
    let attempted = false;
    const racing = {
      put: storage.put,
      get: storage.get,
      async delete(key: string): Promise<void> {
        if (key === target.key && !attempted) {
          attempted = true;
          try {
            await uploadCountPhoto(runtime, racing, countId, "right_shelf", jpeg(), actor, {
              insertImage: async () => ({ id: target.id, object_key: target.key }),
              markImageStored: async () => undefined,
            });
          } catch (error) {
            raceError = error;
          }
        }
        await storage.delete(key);
      },
    };

    const result = await purgeImages(runtime, racing);
    expect(attempted).toBe(true);
    expect(raceError).toBeInstanceOf(StocktakeError);
    expect((raceError as StocktakeError).code).toBe("not_found");
    expect(result).toEqual({ deleted: 1, failed: 0, remaining: 0 });
    expect((await imageRow(target.id)).purged_at).not.toBeNull();
  });
});

describe("signed purge route", () => {
  async function purgeRequest(headers: Record<string, string>): Promise<{ statusCode: number; body: string }> {
    const response = await app.inject({
      method: "POST", url: "/api/internal/stocktake/purge", headers,
    });
    return { statusCode: response.statusCode, body: response.body };
  }

  it("accepts only a current Stocktake-scoped signature and returns the run summary", async () => {
    const userId = await fixture.user("storekeeper");
    const countId = await fixture.count({ status: "open", started_by: userId });
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    await storedImage({
      kind: "count_area", count_id: countId, area: "right_shelf",
      created_at: old, stored_at: old, created_by: userId,
    });
    const accepted = await purgeRequest(signedNow());
    expect(accepted.statusCode).toBe(200);
    expect(JSON.parse(accepted.body)).toEqual({ deleted: 1, failed: 0, remaining: 0 });

    const slackTimestamp = String(Math.floor(Date.now() / 1000));
    const slack = await purgeRequest({
      "x-staycrew-timestamp": slackTimestamp,
      "x-staycrew-signature": `v1=${createHmac("sha256", SECRET).update(`staycrew:slack-drain:v1:${slackTimestamp}`).digest("hex")}`,
    });
    expect(slack.statusCode).toBe(401);
    expect((await purgeRequest({ authorization: `Bearer ${SECRET}` })).statusCode).toBe(401);
    expect((await purgeRequest(sign(String(Math.floor(Date.now() / 1000) - 61)))).statusCode).toBe(401);
    expect((await purgeRequest(sign(String(Math.floor(Date.now() / 1000)), "other-secret"))).statusCode).toBe(401);
  });

  it("503s when the scheduler secret is missing", async () => {
    const saved = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    try {
      expect((await purgeRequest(signedNow())).statusCode).toBe(503);
    } finally {
      process.env.CRON_SECRET = saved;
    }
  });

  it("503s when image storage is unavailable, after signature verification", async () => {
    const noStorageDb = new PostgresDatabase(inject("postgresRuntimeUrl"));
    const noStorage = buildApp({ db: noStorageDb });
    try {
      const response = await noStorage.inject({
        method: "POST", url: "/api/internal/stocktake/purge", headers: signedNow(),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: "image_storage_unavailable" });
      const unsigned = await noStorage.inject({ method: "POST", url: "/api/internal/stocktake/purge" });
      expect(unsigned.statusCode).toBe(401);
    } finally {
      await noStorage.close();
    }
  });

  it("503s on a non-PostgreSQL database after signature verification", async () => {
    const sqlite = createConnection(":memory:");
    const withoutPostgres = buildApp({ db: sqlite, imageStorage: storage });
    try {
      const response = await withoutPostgres.inject({
        method: "POST", url: "/api/internal/stocktake/purge", headers: signedNow(),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: "stocktake_unavailable" });
    } finally {
      await withoutPostgres.close();
      sqlite.close();
    }
  });
});
