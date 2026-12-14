import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildApp } from "../../src/build-app.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../src/auth/session.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import { submitCount } from "../../src/features/stocktake/counts.ts";
import { StocktakeAccessError, StocktakeError } from "../../src/features/stocktake/errors.ts";
import {
  COUNT_AREAS,
  type StocktakeActor,
  type SubmitResult,
} from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-submit-fixture-only";
  await Promise.all([
    owner.query("SELECT 1"),
    runtime.query("SELECT 1"),
    appDatabase.query("SELECT 1"),
  ]);
  app = buildApp({ db: appDatabase });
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

const MONDAY = "2030-01-07";
const TUESDAY = "2030-01-08";
const NEXT_MONDAY = "2030-01-14";

async function eventCount(): Promise<number> {
  return Number((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_events")).rows[0].count);
}

async function requestCount(): Promise<number> {
  return Number((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_requests")).rows[0].count);
}

async function itemName(itemId: number): Promise<string> {
  return (await owner.query("SELECT name FROM staycrew.stocktake_items WHERE id = $1", [itemId])).rows[0].name;
}

async function supplierName(supplierId: number): Promise<string> {
  return (await owner.query("SELECT name FROM staycrew.stocktake_suppliers WHERE id = $1", [supplierId])).rows[0].name;
}

async function itemFollowUp(itemId: number): Promise<string | null> {
  return (await owner.query(
    "SELECT follow_up_since::text AS follow_up_since FROM staycrew.stocktake_items WHERE id = $1",
    [itemId],
  )).rows[0].follow_up_since;
}

async function countLineSnapshot(countId: number, itemId: number): Promise<Record<string, unknown>> {
  return (await owner.query(
    `SELECT par, high_to_pct, cover_pct, effective_par, incoming, shortage
     FROM staycrew.stocktake_count_lines WHERE count_id = $1 AND item_id = $2`,
    [countId, itemId],
  )).rows[0];
}

type ReadyValues = {
  date?: string;
  kind?: "regular" | "correction";
  itemId?: number;
  supplierId?: number | null;
  par?: number | null;
  highToPct?: number;
  shelf?: number | null;
  storage?: number | null;
  followUpSince?: string | null;
  confirmed?: boolean;
  photos?: boolean;
};

/** An open count with one line and, by default, a usable photo in every area. */
async function readyCount(values: ReadyValues = {}) {
  const userId = await fixture.user("storekeeper");
  const itemId = values.itemId ?? await fixture.item({
    par: values.par === undefined ? 10 : values.par,
    high_to_pct: values.highToPct ?? 15,
    supplier_id: values.supplierId ?? null,
    follow_up_since: values.followUpSince ?? null,
  });
  const countId = await fixture.count({
    count_date: values.date ?? MONDAY,
    kind: values.kind ?? "regular",
    status: "open",
    started_by: userId,
  });
  await fixture.countLine(countId, itemId, {
    shelf: values.shelf === undefined ? 2 : values.shelf,
    storage: values.storage === undefined ? 3 : values.storage,
    confirmed: values.confirmed ?? true,
    counted_by: userId,
    counted_at: new Date().toISOString(),
  });
  if (values.photos !== false) {
    const now = new Date().toISOString();
    for (const area of COUNT_AREAS) {
      await fixture.image({ count_id: countId, area, stored_at: now, attached_at: now });
    }
  }
  return { userId, actor: actor(userId), countId, itemId };
}

describe("Submission readiness", () => {
  it("refuses a count with no lines", async () => {
    const userId = await fixture.user("storekeeper");
    const countId = await fixture.count({ count_date: MONDAY, status: "open", started_by: userId });
    await expect(submitCount(runtime, countId, actor(userId))).rejects.toMatchObject({ code: "count_empty" });
    expect(await eventCount()).toBe(0);
  });

  it("names every unconfirmed item and every area without a usable photo", async () => {
    const userId = await fixture.user("storekeeper");
    const confirmedItem = await fixture.item({ par: 10 });
    const unconfirmedItem = await fixture.item({ par: 10 });
    const countId = await fixture.count({ count_date: MONDAY, status: "open", started_by: userId });
    await fixture.countLine(countId, confirmedItem, {
      shelf: 1, storage: 1, confirmed: true, counted_by: userId, counted_at: new Date().toISOString(),
    });
    await fixture.countLine(countId, unconfirmedItem, { shelf: 1, storage: 1, confirmed: false });
    const now = new Date().toISOString();
    const expired = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
    for (const area of COUNT_AREAS) {
      if (area === "storage_back") continue;
      await fixture.image({
        count_id: countId,
        area,
        stored_at: now,
        attached_at: now,
        ...(area === "unpacked" ? { created_at: expired } : {}),
      });
    }
    const error = await submitCount(runtime, countId, actor(userId)).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(StocktakeError);
    expect(error).toMatchObject({
      code: "count_incomplete",
      details: {
        missing_items: [{ item_id: unconfirmedItem, name: await itemName(unconfirmedItem) }],
        missing_areas: ["storage_back", "unpacked"],
      },
    });
    expect(await eventCount()).toBe(0);
    expect(await requestCount()).toBe(0);
  });

  it("refuses an unconfirmed line even when every area has a photo", async () => {
    const ready = await readyCount({ confirmed: false });
    const error = await submitCount(runtime, ready.countId, ready.actor).catch((value: unknown) => value);
    expect(error).toMatchObject({
      code: "count_incomplete",
      details: {
        missing_items: [{ item_id: ready.itemId, name: await itemName(ready.itemId) }],
        missing_areas: [],
      },
    });
  });

  it("accepts a correction without new photos", async () => {
    const ready = await readyCount({ kind: "correction", photos: false, shelf: 10, storage: 10 });
    const result = await submitCount(runtime, ready.countId, ready.actor);
    expect(result.count_id).toBe(ready.countId);
    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([]);
  });

  it("refuses a discarded count", async () => {
    const ready = await readyCount();
    await owner.query("UPDATE staycrew.stocktake_counts SET status = 'discarded' WHERE id = $1", [ready.countId]);
    await expect(submitCount(runtime, ready.countId, ready.actor)).rejects.toMatchObject({ code: "count_discarded" });
  });

  it("refuses actors other than Storekeeper", async () => {
    const ready = await readyCount();
    for (const role of ["admin", "purchasing", "cleaner"] as const) {
      const userId = await fixture.user(role);
      await expect(submitCount(runtime, ready.countId, actor(userId, role)))
        .rejects.toBeInstanceOf(StocktakeAccessError);
    }
  });
});

describe("Submission snapshots and follow-up", () => {
  it("saves the current PAR, High TO, cover and incoming on every line", async () => {
    await fixture.settings({ high_to_on: true, high_to_since: new Date().toISOString() });
    const supplierId = await fixture.supplier({ order_days: [1], cover_day: 1, cover_pct: 20 });
    const ready = await readyCount({ supplierId, par: 10, highToPct: 15, shelf: 2, storage: 3 });
    const incomingRequest = await fixture.request({ supplier_id: supplierId, status: "incoming" });
    await fixture.requestLine(incomingRequest, ready.itemId, {
      requested: 4, confirmed: null, received: null, drop_reason: null,
    });
    const result = await submitCount(runtime, ready.countId, ready.actor);
    expect(await countLineSnapshot(ready.countId, ready.itemId)).toMatchObject({
      par: 10, high_to_pct: 15, cover_pct: 20, effective_par: 14, incoming: 4, shortage: 5,
    });
    expect(result.requests).toHaveLength(1);
    expect(typeof result.requests[0].po_number).toBe("string");
    expect(result.requests[0].supplier_id).toBe(supplierId);
    expect(result.requests[0].lines).toEqual([{
      item_id: ready.itemId,
      name: await itemName(ready.itemId),
      count_unit: "each",
      requested: 5,
    }]);
    expect(result.waiting).toEqual([]);
  });

  it("clears follow-up on an order day when there is no shortage", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const ready = await readyCount({
      supplierId, par: 10, highToPct: 0, shelf: 10, storage: 10, followUpSince: MONDAY,
    });
    await submitCount(runtime, ready.countId, ready.actor);
    expect(await itemFollowUp(ready.itemId)).toBeNull();
  });

  it("keeps a follow-up flag set after the count date", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const ready = await readyCount({
      supplierId, par: 10, highToPct: 0, shelf: 10, storage: 10, followUpSince: TUESDAY,
    });
    await submitCount(runtime, ready.countId, ready.actor);
    expect(await itemFollowUp(ready.itemId)).toBe(TUESDAY);
  });

  it("clears follow-up on an order day even with a shortage", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const ready = await readyCount({ supplierId, par: 10, highToPct: 0, shelf: 0, storage: 0 });
    const result = await submitCount(runtime, ready.countId, ready.actor);
    expect(await itemFollowUp(ready.itemId)).toBeNull();
    expect(result.requests[0].lines[0].requested).toBe(10);
  });

  it("sets follow-up and reports the next order day for a shortage on a non-order day", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const ready = await readyCount({
      date: TUESDAY, supplierId, par: 10, highToPct: 0, shelf: 0, storage: 0,
    });
    const result = await submitCount(runtime, ready.countId, ready.actor);
    expect(await itemFollowUp(ready.itemId)).toBe(TUESDAY);
    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([{
      item_id: ready.itemId,
      name: await itemName(ready.itemId),
      count_unit: "each",
      shortage: 10,
      supplier_name: await supplierName(supplierId),
      next_order_day: NEXT_MONDAY,
    }]);
  });
});

describe("Submission requests and replay", () => {
  it("creates the request in the same transaction and saves the full result", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const ready = await readyCount({ supplierId, par: 10, highToPct: 0, shelf: 0, storage: 0 });
    const result = await submitCount(runtime, ready.countId, ready.actor);
    expect(result.count_id).toBe(ready.countId);
    expect(result.count_date).toBe(MONDAY);
    expect(typeof result.submitted_at).toBe("string");
    expect(result.requests).toHaveLength(1);
    expect(result.requests[0].lines).toEqual([{
      item_id: ready.itemId,
      name: await itemName(ready.itemId),
      count_unit: "each",
      requested: 10,
    }]);
    const row = (await owner.query(
      "SELECT status, submitted_by, submitted_at, result FROM staycrew.stocktake_counts WHERE id = $1",
      [ready.countId],
    )).rows[0];
    expect(row.status).toBe("submitted");
    expect(Number(row.submitted_by)).toBe(ready.userId);
    expect(row.submitted_at).toBe(result.submitted_at);
    expect(row.result).toEqual(result);
    expect(await eventCount()).toBe(1);
    expect(await requestCount()).toBe(1);
  });

  it("replays the saved result after later Catalogue edits and creates nothing new", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const ready = await readyCount({ supplierId, par: 10, highToPct: 0, shelf: 0, storage: 0 });
    const first = await submitCount(runtime, ready.countId, ready.actor);
    const eventsAfterFirst = await eventCount();
    const requestsAfterFirst = await requestCount();
    await owner.query("UPDATE staycrew.stocktake_items SET par = 99, name = 'Renamed' WHERE id = $1", [ready.itemId]);
    const second = await submitCount(runtime, ready.countId, ready.actor);
    expect(second).toEqual(first);
    expect(await eventCount()).toBe(eventsAfterFirst);
    expect(await requestCount()).toBe(requestsAfterFirst);
    expect(await countLineSnapshot(ready.countId, ready.itemId)).toMatchObject({ par: 10, shortage: 10 });
  });

  it("creates no request when the count has no shortage", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const ready = await readyCount({ supplierId, par: 10, highToPct: 0, shelf: 10, storage: 10 });
    const result = await submitCount(runtime, ready.countId, ready.actor);
    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([]);
    expect(await requestCount()).toBe(0);
  });
});

describe("Submit route", () => {
  it("submits over HTTP and replays the saved result", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const ready = await readyCount({ supplierId, par: 10, highToPct: 0, shelf: 0, storage: 0 });
    const headers = { cookie: cookie(ready.userId, "storekeeper") };
    const first = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${ready.countId}/submit`, headers,
    });
    expect(first.statusCode).toBe(200);
    const body = first.json() as SubmitResult;
    expect(body.count_id).toBe(ready.countId);
    expect(body.requests).toHaveLength(1);
    const second = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${ready.countId}/submit`, headers,
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(body);
  });

  it("returns count_incomplete with the missing items and areas", async () => {
    const ready = await readyCount({ photos: false, confirmed: false });
    const response = await app.inject({
      method: "POST",
      url: `/api/stocktake/counts/${ready.countId}/submit`,
      headers: { cookie: cookie(ready.userId, "storekeeper") },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      code: "count_incomplete",
      missing_items: [{ item_id: ready.itemId, name: await itemName(ready.itemId) }],
      missing_areas: [...COUNT_AREAS],
    });
  });

  it("returns count_empty for a count with no lines", async () => {
    const userId = await fixture.user("storekeeper");
    const countId = await fixture.count({ count_date: MONDAY, status: "open", started_by: userId });
    const response = await app.inject({
      method: "POST",
      url: `/api/stocktake/counts/${countId}/submit`,
      headers: { cookie: cookie(userId, "storekeeper") },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: "count_empty" });
  });

  it("returns count_discarded for a discarded count", async () => {
    const ready = await readyCount();
    await owner.query("UPDATE staycrew.stocktake_counts SET status = 'discarded' WHERE id = $1", [ready.countId]);
    const response = await app.inject({
      method: "POST",
      url: `/api/stocktake/counts/${ready.countId}/submit`,
      headers: { cookie: cookie(ready.userId, "storekeeper") },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "count_discarded" });
  });

  it("refuses a non-Storekeeper", async () => {
    const ready = await readyCount();
    const adminId = await fixture.user("admin");
    const response = await app.inject({
      method: "POST",
      url: `/api/stocktake/counts/${ready.countId}/submit`,
      headers: { cookie: cookie(adminId, "admin") },
    });
    expect(response.statusCode).toBe(403);
  });
});
