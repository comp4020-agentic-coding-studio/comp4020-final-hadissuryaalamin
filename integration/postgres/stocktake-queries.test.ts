import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildApp } from "../../src/build-app.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../src/auth/session.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import { getCount } from "../../src/features/stocktake/counts.ts";
import { StocktakeAccessError } from "../../src/features/stocktake/errors.ts";
import { getRequestDetail, listCounts, listRequests } from "../../src/features/stocktake/queries.ts";
import type { StocktakeActor } from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-queries-fixture-only";
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1"), appDatabase.query("SELECT 1")]);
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

async function user(role: Role = "storekeeper"): Promise<{ userId: number; actor: StocktakeActor }> {
  const userId = await fixture.user(role);
  return { userId, actor: actor(userId, role) };
}

type LineValues = {
  itemId: number;
  shelf?: number;
  storage?: number;
  par?: number | null;
  highToPct?: number;
  coverPct?: number;
  effectivePar?: number | null;
  incoming?: number;
  shortage?: number;
};

async function submittedCount(values: {
  date?: string;
  kind?: "regular" | "correction";
  userId?: number;
  lines?: LineValues[];
  photos?: { area: string; expired?: boolean }[];
} = {}): Promise<number> {
  const userId = values.userId ?? await fixture.user("storekeeper");
  const countId = await fixture.count({
    count_date: values.date ?? fixture.nextDate(),
    kind: values.kind ?? "regular",
    status: "submitted",
    started_by: userId,
    submitted_by: userId,
    submitted_at: new Date().toISOString(),
  });
  for (const line of values.lines ?? []) {
    await fixture.countLine(countId, line.itemId, {
      shelf: line.shelf ?? 1,
      storage: line.storage ?? 2,
      confirmed: true,
      counted_by: userId,
      counted_at: new Date().toISOString(),
      par: line.par === undefined ? 10 : line.par,
      high_to_pct: line.highToPct ?? 15,
      cover_pct: line.coverPct ?? 0,
      effective_par: line.effectivePar === undefined ? 12 : line.effectivePar,
      incoming: line.incoming ?? 0,
      shortage: line.shortage ?? 0,
    });
  }
  for (const photo of values.photos ?? []) {
    const createdAt = photo.expired
      ? new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString()
      : new Date().toISOString();
    await fixture.image({
      count_id: countId,
      area: photo.area,
      created_at: createdAt,
      stored_at: createdAt,
      attached_at: createdAt,
    });
  }
  return countId;
}

type RequestLineValues = {
  itemId: number;
  requested?: number;
  confirmed?: number | null;
  received?: number | null;
  dropReason?: string | null;
  name?: string;
  price?: number | null;
  par?: number;
  highToPct?: number;
  coverPct?: number;
  effectivePar?: number;
};

async function requestWith(values: {
  supplierId?: number | null;
  status?: string;
  countId?: number;
  lines?: RequestLineValues[];
} = {}): Promise<{ requestId: number; lineIds: number[] }> {
  const countId = values.countId ?? await submittedCount();
  const requestId = await fixture.request({
    supplier_id: values.supplierId === undefined ? null : values.supplierId,
    status: values.status ?? "pending",
    count_id: countId,
  });
  const lineIds: number[] = [];
  for (const line of values.lines ?? []) {
    lineIds.push(await fixture.requestLine(requestId, line.itemId, {
      requested: line.requested ?? 5,
      confirmed: line.confirmed ?? null,
      received: line.received ?? null,
      drop_reason: line.dropReason ?? null,
      name: line.name ?? `Item ${line.itemId}`,
      price: line.price ?? null,
      par: line.par ?? 5,
      high_to_pct: line.highToPct ?? 15,
      cover_pct: line.coverPct ?? 0,
      effective_par: line.effectivePar ?? 6,
      source_count_id: countId,
    }));
  }
  return { requestId, lineIds };
}

async function poNumber(requestId: number): Promise<string | null> {
  return (await owner.query<{ po_number: string | null }>(
    "SELECT po_number FROM staycrew.stocktake_requests WHERE id = $1",
    [requestId],
  )).rows[0].po_number;
}

describe("Request list", () => {
  it("lists pending, incoming and history for every Stocktake role", async () => {
    const supplierId = await fixture.supplier();
    const pending = await requestWith({ supplierId, status: "pending" });
    const incoming = await requestWith({ supplierId: await fixture.supplier(), status: "incoming" });
    const received = await requestWith({ status: "received" });
    const rejected = await requestWith({ status: "rejected" });
    const replaced = await requestWith({ status: "replaced" });

    for (const role of ["admin", "storekeeper", "purchasing"] as const) {
      const who = await user(role);
      const pendingList = await listRequests(runtime, { status: "pending" }, who.actor);
      expect(pendingList.requests.map((request) => request.id)).toEqual([pending.requestId]);
      expect(pendingList.counts).toEqual({ pending: 1, incoming: 1 });
      const incomingList = await listRequests(runtime, { status: "incoming" }, who.actor);
      expect(incomingList.requests.map((request) => request.id)).toEqual([incoming.requestId]);
      const history = await listRequests(runtime, { status: "history" }, who.actor);
      expect(history.requests.map((request) => request.id).sort()).toEqual(
        [received.requestId, rejected.requestId, replaced.requestId].sort(),
      );
    }
  });

  it("filters by PO number and supplier name", async () => {
    const supplierId = await fixture.supplier({ name: "Capital Linen" });
    const target = await requestWith({ supplierId, status: "pending" });
    await requestWith({ supplierId: await fixture.supplier({ name: "Woolworths" }), status: "pending" });
    const po = await poNumber(target.requestId);
    const who = await user();

    const byPo = await listRequests(runtime, { status: "pending", q: po ?? "" }, who.actor);
    expect(byPo.requests.map((request) => request.id)).toEqual([target.requestId]);
    const byName = await listRequests(runtime, { status: "pending", q: "capital" }, who.actor);
    expect(byName.requests.map((request) => request.id)).toEqual([target.requestId]);
  });

  it("returns pending and incoming in full and pages history 30 at a time", async () => {
    const who = await user();
    for (let index = 0; index < 31; index += 1) {
      await requestWith({ supplierId: await fixture.supplier(), status: "pending" });
    }
    const pending = await listRequests(runtime, { status: "pending" }, who.actor);
    expect(pending.requests).toHaveLength(31);
    expect(pending.next_before).toBeNull();

    for (let index = 0; index < 31; index += 1) {
      await requestWith({ status: "received" });
    }
    const first = await listRequests(runtime, { status: "history" }, who.actor);
    expect(first.requests).toHaveLength(30);
    expect(first.next_before).toBe(first.requests[29].id);
    const second = await listRequests(runtime, { status: "history", before: first.next_before ?? 0 }, who.actor);
    expect(second.requests).toHaveLength(1);
    expect(second.next_before).toBeNull();
  });

  it("returns every status when no status is given", async () => {
    const who = await user();
    const pending = await requestWith({ supplierId: await fixture.supplier(), status: "pending" });
    const incoming = await requestWith({ supplierId: await fixture.supplier(), status: "incoming" });
    const received = await requestWith({ status: "received" });
    const all = await listRequests(runtime, {}, who.actor);
    expect(all.requests.map((request) => request.id)).toEqual(
      [received.requestId, incoming.requestId, pending.requestId],
    );
    expect(all.next_before).toBeNull();
  });

  it("refuses actors outside the three Stocktake roles", async () => {
    const cleaner = await user("cleaner");
    await expect(listRequests(runtime, {}, cleaner.actor)).rejects.toBeInstanceOf(StocktakeAccessError);
  });
});

describe("Request detail", () => {
  it("returns reasons, evidence, item photos and the timeline", async () => {
    const who = await user();
    const supplierId = await fixture.supplier();
    const itemId = await fixture.item({ supplier_id: supplierId });
    const imageId = await fixture.image({ kind: "item_photo", item_id: itemId });
    await owner.query("UPDATE staycrew.stocktake_items SET image_id = $1 WHERE id = $2", [imageId, itemId]);
    const request = await requestWith({
      supplierId,
      status: "incoming",
      lines: [{ itemId, requested: 10, confirmed: 8 }],
    });
    await fixture.event({
      actor_id: who.userId,
      via: "web",
      action: "adjust-line",
      entity_type: "request",
      entity_id: request.requestId,
      detail: { line_id: request.lineIds[0], old: 10, new: 8, reason: "Supplier reduced", image_id: imageId },
    });

    const detail = await getRequestDetail(runtime, request.requestId, who.actor);
    expect(detail.lines[0].image_id).toBe(imageId);
    expect(detail.lines[0].confirmed).toBe(8);
    expect(detail.lines[0].expected).toBe(8);
    expect(detail.lines[0].adjustments).toEqual([
      expect.objectContaining({ from: 10, to: 8, reason: "Supplier reduced", image_id: imageId }),
    ]);
    expect(detail.timeline.map((entry) => entry.action)).toContain("adjust-line");
    expect(detail.read_only).toBe(false);
  });

  it("marks the No supplier list read-only", async () => {
    const who = await user();
    const request = await requestWith({ status: "pending", lines: [{ itemId: await fixture.item() }] });
    const detail = await getRequestDetail(runtime, request.requestId, who.actor);
    expect(detail.read_only).toBe(true);
    expect(detail.po_number).toBeNull();
    expect(detail.supplier_id).toBeNull();
  });

  it("keeps request snapshots after Catalogue edits", async () => {
    const who = await user();
    const supplierId = await fixture.supplier();
    const itemId = await fixture.item({ supplier_id: supplierId, par: 5, high_to_pct: 15, purchase_price: 2.5 });
    const request = await requestWith({
      supplierId,
      status: "incoming",
      lines: [{ itemId, requested: 5, name: "Old name", price: 2.5, par: 5, highToPct: 15, coverPct: 0, effectivePar: 6 }],
    });
    await owner.query(
      "UPDATE staycrew.stocktake_items SET name = 'New name', par = 99, high_to_pct = 0, purchase_price = 9.99 WHERE id = $1",
      [itemId],
    );
    const detail = await getRequestDetail(runtime, request.requestId, who.actor);
    expect(detail.lines[0]).toMatchObject({
      name: "Old name",
      price: 2.5,
      par: 5,
      high_to_pct: 15,
      cover_pct: 0,
      effective_par: 6,
    });
  });

  it("never exposes storage keys, password hashes or unattached evidence", async () => {
    const who = await user();
    const supplierId = await fixture.supplier();
    const itemId = await fixture.item({ supplier_id: supplierId });
    const request = await requestWith({ supplierId, status: "incoming", lines: [{ itemId }] });
    await fixture.image({ kind: "order_evidence", request_line_id: request.lineIds[0], created_by: who.userId });
    const detail = await getRequestDetail(runtime, request.requestId, who.actor);
    const text = JSON.stringify(detail);
    expect(text).not.toContain("password_hash");
    expect(text).not.toContain("object_key");
    expect(text).not.toContain("fixture-only");
    expect(detail.lines[0].adjustments).toEqual([]);
  });

  it("refuses unknown requests and actors outside the three roles", async () => {
    const who = await user();
    await expect(getRequestDetail(runtime, 999999, who.actor)).rejects.toMatchObject({ code: "not_found" });
    const cleaner = await user("cleaner");
    await expect(getRequestDetail(runtime, 1, cleaner.actor)).rejects.toBeInstanceOf(StocktakeAccessError);
  });
});

describe("Count history", () => {
  it("lists submitted counts newest first with submitter, line and photo counts", async () => {
    const who = await user();
    const itemId = await fixture.item();
    const older = await submittedCount({
      userId: who.userId,
      lines: [{ itemId }],
      photos: [{ area: "right_shelf" }, { area: "middle_shelf", expired: true }],
    });
    const newer = await submittedCount({ userId: who.userId, lines: [{ itemId }] });
    const history = await listCounts(runtime, {}, who.actor);
    expect(history.counts.map((count) => count.id)).toEqual([newer, older]);
    expect(history.counts[1]).toMatchObject({
      id: older,
      kind: "regular",
      line_count: 1,
      photo_count: 2,
      submitted_by: { user_id: who.userId },
    });
    expect(history.next_before).toBeNull();
  });

  it("counts only attached, non-removed area photos", async () => {
    const who = await user();
    const countId = await submittedCount({
      userId: who.userId,
      lines: [{ itemId: await fixture.item() }],
      photos: [{ area: "right_shelf" }],
    });
    const now = new Date().toISOString();
    await fixture.image({ count_id: countId, area: "middle_shelf", stored_at: now, attached_at: null });
    await fixture.image({ count_id: countId, area: "back_shelf_1", stored_at: now, attached_at: now, deleted_at: now });
    const history = await listCounts(runtime, {}, who.actor);
    expect(history.counts[0].photo_count).toBe(1);
  });

  it("pages 30 at a time", async () => {
    const who = await user();
    for (let index = 0; index < 31; index += 1) await submittedCount({ userId: who.userId });
    const first = await listCounts(runtime, {}, who.actor);
    expect(first.counts).toHaveLength(30);
    expect(first.next_before).toBe(first.counts[29].id);
    const second = await listCounts(runtime, { before: first.next_before ?? 0 }, who.actor);
    expect(second.counts).toHaveLength(1);
    expect(second.next_before).toBeNull();
  });

  it("keeps count snapshots after Catalogue edits", async () => {
    const who = await user();
    const supplierId = await fixture.supplier({ cover_day: 4, cover_pct: 10 });
    const itemId = await fixture.item({ supplier_id: supplierId, par: 10, high_to_pct: 15 });
    const countId = await submittedCount({
      userId: who.userId,
      lines: [{ itemId, shelf: 2, storage: 3, par: 10, highToPct: 15, coverPct: 0, effectivePar: 12, incoming: 3, shortage: 2 }],
    });
    await owner.query("UPDATE staycrew.stocktake_items SET par = 99, high_to_pct = 0 WHERE id = $1", [itemId]);
    await owner.query("UPDATE staycrew.stocktake_suppliers SET cover_day = 1, cover_pct = 50 WHERE id = $1", [supplierId]);
    const count = await getCount(runtime, countId, who.actor);
    expect(count.lines[0]).toMatchObject({
      par: 10,
      high_to_pct: 15,
      cover_pct: 0,
      effective_par: 12,
      incoming: 3,
      preview_order: 2,
    });
  });

  it("keeps expired photo metadata in the count detail", async () => {
    const who = await user();
    const countId = await submittedCount({
      userId: who.userId,
      lines: [{ itemId: await fixture.item() }],
      photos: [{ area: "right_shelf", expired: true }],
    });
    const count = await getCount(runtime, countId, who.actor);
    expect(count.photos).toEqual([
      expect.objectContaining({ area: "right_shelf", image_id: null, expired: true }),
    ]);
    expect(count.lines).toHaveLength(1);
  });

  it("refuses actors outside the three Stocktake roles", async () => {
    const cleaner = await user("cleaner");
    await expect(listCounts(runtime, {}, cleaner.actor)).rejects.toBeInstanceOf(StocktakeAccessError);
  });
});

describe("History routes through buildApp", () => {
  it("serves the request list, request detail and count history to all three roles", async () => {
    const supplierId = await fixture.supplier();
    const request = await requestWith({
      supplierId,
      status: "pending",
      lines: [{ itemId: await fixture.item({ supplier_id: supplierId }) }],
    });
    const countId = await submittedCount({ lines: [{ itemId: await fixture.item() }] });

    for (const role of ["admin", "storekeeper", "purchasing"] as const) {
      const who = await user(role);
      const headers = { cookie: cookie(who.userId, role) };
      const list = await app.inject({ method: "GET", url: "/api/stocktake/requests?status=pending", headers });
      expect(list.statusCode).toBe(200);
      expect(list.json().requests.map((entry: { id: number }) => entry.id)).toContain(request.requestId);
      const detail = await app.inject({ method: "GET", url: `/api/stocktake/requests/${request.requestId}`, headers });
      expect(detail.statusCode).toBe(200);
      expect(detail.json()).toMatchObject({ id: request.requestId, status: "pending" });
      const counts = await app.inject({ method: "GET", url: "/api/stocktake/counts", headers });
      expect(counts.statusCode).toBe(200);
      expect(counts.json().counts.map((entry: { id: number }) => entry.id)).toContain(countId);
      const count = await app.inject({ method: "GET", url: `/api/stocktake/counts/${countId}`, headers });
      expect(count.statusCode).toBe(200);
      expect(count.json()).toMatchObject({ id: countId, status: "submitted" });
    }
  });

  it("401s signed-out callers and 403s a Cleaner", async () => {
    const cleaner = await user("cleaner");
    const headers = { cookie: cookie(cleaner.userId, "cleaner") };
    for (const url of ["/api/stocktake/requests", "/api/stocktake/requests/1", "/api/stocktake/counts", "/api/stocktake/counts/1"]) {
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(403);
    }
  });

  it("returns invalid_input for a bad status or cursor", async () => {
    const who = await user();
    const headers = { cookie: cookie(who.userId, "storekeeper") };
    const status = await app.inject({ method: "GET", url: "/api/stocktake/requests?status=bogus", headers });
    expect(status.statusCode).toBe(400);
    expect(status.json()).toMatchObject({ code: "invalid_input" });
    const cursor = await app.inject({ method: "GET", url: "/api/stocktake/counts?before=abc", headers });
    expect(cursor.statusCode).toBe(400);
    expect(cursor.json()).toMatchObject({ code: "invalid_input" });
  });

  it("returns not_found for an unknown request or count", async () => {
    const who = await user();
    const headers = { cookie: cookie(who.userId, "storekeeper") };
    expect((await app.inject({ method: "GET", url: "/api/stocktake/requests/999999", headers })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/stocktake/counts/999999", headers })).statusCode).toBe(404);
  });
});
