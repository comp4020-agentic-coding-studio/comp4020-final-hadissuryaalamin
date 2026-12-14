import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import { saveLine, startCount, submitCount } from "../../src/features/stocktake/counts.ts";
import { adjustLine, approveRequest, receiveRequest } from "../../src/features/stocktake/requests.ts";
import { purgeImages } from "../../src/features/stocktake/purge.ts";
import { stocktakeDate } from "../../src/features/stocktake/schedule.ts";
import { createInMemoryImageStorage } from "../../src/features/stocktake/storage.ts";
import {
  COUNT_AREAS,
  type StocktakeActor,
  type StocktakeImageStorage,
  type SubmitResult,
} from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

const MONDAY = "2030-01-07";
let sourceDay = 0;
let storage: StocktakeImageStorage;

beforeAll(async () => {
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1")]);
});

beforeEach(async () => {
  sourceDay = 0;
  storage = createInMemoryImageStorage();
  await fixture.reset();
});

afterAll(async () => {
  await fixture.reset();
  await Promise.all([owner.close(), runtime.close()]);
});

function actor(userId: number, role: Role = "storekeeper"): StocktakeActor {
  return { userId, role, via: "web" };
}

async function storekeeper(): Promise<{ userId: number; actor: StocktakeActor }> {
  const userId = await fixture.user("storekeeper");
  return { userId, actor: actor(userId) };
}

async function purchasing(): Promise<{ userId: number; actor: StocktakeActor }> {
  const userId = await fixture.user("purchasing");
  return { userId, actor: actor(userId, "purchasing") };
}

async function events(action?: string): Promise<{ action: string; actor_id: number | null; via: string }[]> {
  const rows = (await owner.query<{ action: string; actor_id: string | null; via: string }>(
    `SELECT action, actor_id, via FROM staycrew.stocktake_events ${action ? "WHERE action = $1" : ""} ORDER BY id`,
    action ? [action] : [],
  )).rows;
  return rows.map((row) => ({
    action: row.action,
    actor_id: row.actor_id === null ? null : Number(row.actor_id),
    via: row.via,
  }));
}

async function requestCount(): Promise<number> {
  return Number((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_requests")).rows[0].count);
}

async function openCountCount(): Promise<number> {
  return Number((await owner.query(
    "SELECT count(*) AS count FROM staycrew.stocktake_counts WHERE status = 'open'",
  )).rows[0].count);
}

async function requestStatus(requestId: number): Promise<string> {
  return (await owner.query<{ status: string }>(
    "SELECT status FROM staycrew.stocktake_requests WHERE id = $1",
    [requestId],
  )).rows[0].status;
}

async function requestLineRow(lineId: number): Promise<{
  confirmed: number | null;
  received: number | null;
  received_by: number | null;
}> {
  return (await owner.query<{ confirmed: number | null; received: number | null; received_by: number | null }>(
    "SELECT confirmed, received, received_by FROM staycrew.stocktake_request_lines WHERE id = $1",
    [lineId],
  )).rows[0];
}

async function countLineRow(countId: number, itemId: number): Promise<{
  storage: number | null;
  confirmed: boolean;
  revision: number;
}> {
  const row = (await owner.query<{ storage: number | null; confirmed: boolean; revision: string }>(
    "SELECT storage, confirmed, revision FROM staycrew.stocktake_count_lines WHERE count_id = $1 AND item_id = $2",
    [countId, itemId],
  )).rows[0];
  return { storage: row.storage, confirmed: row.confirmed, revision: Number(row.revision) };
}

async function imageRow(imageId: number): Promise<{
  object_key: string;
  attached_at: string | null;
  purged_at: string | null;
}> {
  return (await owner.query<{ object_key: string; attached_at: string | null; purged_at: string | null }>(
    "SELECT object_key, attached_at::text AS attached_at, purged_at::text AS purged_at FROM staycrew.stocktake_images WHERE id = $1",
    [imageId],
  )).rows[0];
}

function sourceDate(): string {
  sourceDay += 1;
  return new Date(Date.UTC(2030, 2, sourceDay)).toISOString().slice(0, 10);
}

async function item(name: string, supplierId: number | null, par = 10): Promise<number> {
  return fixture.item({ name, supplier_id: supplierId, par, high_to_pct: 0 });
}

/** An open count with one confirmed line and a usable photo in every area. */
async function readyCount(itemId: number): Promise<{ countId: number; userId: number; actor: StocktakeActor }> {
  const userId = await fixture.user("storekeeper");
  const countId = await fixture.count({ count_date: MONDAY, kind: "regular", status: "open", started_by: userId });
  await fixture.countLine(countId, itemId, {
    shelf: 0, storage: 0, confirmed: true, counted_by: userId, counted_at: new Date().toISOString(),
  });
  const now = new Date().toISOString();
  for (const area of COUNT_AREAS) {
    await fixture.image({ count_id: countId, area, stored_at: now, attached_at: now });
  }
  return { countId, userId, actor: actor(userId) };
}

async function pendingRequest(
  supplierId: number | null,
  lines: { itemId: number; requested?: number }[],
): Promise<{ requestId: number; lineIds: number[] }> {
  const countId = await fixture.count({ count_date: sourceDate(), status: "submitted" });
  const requestId = await fixture.request({ supplier_id: supplierId, status: "pending", count_id: countId });
  const lineIds: number[] = [];
  for (const line of lines) {
    lineIds.push(await fixture.requestLine(requestId, line.itemId, {
      requested: line.requested ?? 5,
      source_count_id: countId,
    }));
  }
  return { requestId, lineIds };
}

async function incomingRequest(
  supplierId: number | null,
  lines: { itemId: number; requested?: number }[],
): Promise<{ requestId: number; lineIds: number[] }> {
  const countId = await fixture.count({ count_date: sourceDate(), status: "submitted" });
  const requestId = await fixture.request({ supplier_id: supplierId, status: "incoming", count_id: countId });
  const lineIds: number[] = [];
  for (const line of lines) {
    lineIds.push(await fixture.requestLine(requestId, line.itemId, {
      requested: line.requested ?? 5,
      source_count_id: countId,
    }));
  }
  return { requestId, lineIds };
}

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

describe("Submission and approval races", () => {
  it("two concurrent submissions store one result and one event", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const counted = await item("Race Submit", supplierId);
    const ready = await readyCount(counted);

    const results = await Promise.allSettled([
      submitCount(runtime, ready.countId, ready.actor),
      submitCount(runtime, ready.countId, ready.actor),
    ]);

    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    const [first, second] = results as PromiseFulfilledResult<SubmitResult>[];
    expect(second.value).toEqual(first.value);
    expect(first.value.requests).toHaveLength(1);
    expect(await requestCount()).toBe(1);
    const submitEvents = await events("submit-count");
    expect(submitEvents).toHaveLength(1);
    expect(submitEvents[0]).toMatchObject({ actor_id: ready.userId, via: "web" });
    const stored = (await owner.query<{ result: SubmitResult }>(
      "SELECT result FROM staycrew.stocktake_counts WHERE id = $1",
      [ready.countId],
    )).rows[0].result;
    expect(stored).toEqual(first.value);
  });

  it("races submission against approval without two current versions", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier({ order_days: [1, 4] });
    const counted = await item("Race Counted", supplierId);
    const ready = await readyCount(counted);
    const { requestId } = await pendingRequest(supplierId, [{ itemId: counted }]);

    const [approval, submission] = await Promise.allSettled([
      approveRequest(runtime, requestId, {}, purchasingActor),
      submitCount(runtime, ready.countId, ready.actor),
    ]);

    expect(submission.status).toBe("fulfilled");
    if (submission.status !== "fulfilled") return;
    const created = submission.value.requests.find((request) => request.supplier_id === supplierId);
    if (approval.status === "fulfilled") {
      expect(await requestStatus(requestId)).toBe("incoming");
      expect(created).toBeDefined();
    } else {
      expect(approval.reason).toMatchObject({ code: "request_replaced" });
      expect(await requestStatus(requestId)).toBe("replaced");
      expect((approval.reason as { details: { latest_request_id: number | null } }).details.latest_request_id)
        .toBe(created?.request_id ?? null);
    }
    const pending = (await owner.query(
      "SELECT count(*) AS count FROM staycrew.stocktake_requests WHERE supplier_id = $1 AND status = 'pending'",
      [supplierId],
    )).rows[0];
    expect(Number(pending.count)).toBeLessThanOrEqual(1);
  });

  it("two concurrent approvals produce one incoming request and one event", async () => {
    const { userId, actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Race Approve One", supplierId);
    const second = await item("Race Approve Two", supplierId);
    const { requestId } = await pendingRequest(supplierId, [{ itemId: first }, { itemId: second }]);

    const results = await Promise.allSettled([
      approveRequest(runtime, requestId, {}, purchasingActor),
      approveRequest(runtime, requestId, {}, purchasingActor),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((result) => result.status === "rejected");
    expect(refused).toMatchObject({ status: "rejected", reason: { code: "already_decided" } });
    expect(await requestStatus(requestId)).toBe("incoming");
    const approveEvents = await events("approve-request");
    expect(approveEvents).toHaveLength(1);
    expect(approveEvents[0]).toMatchObject({ actor_id: userId, via: "web" });
  });
});

describe("Count and receipt races", () => {
  it("starting a count while a receipt arrives keeps one open count and one receipt", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const received = await item("Race Receipt", supplierId);
    const countId = await fixture.count({ count_date: stocktakeDate(), status: "open", started_by: keeper.userId });
    await fixture.countLine(countId, received, { shelf: 0, storage: 0, confirmed: true });
    const before = await countLineRow(countId, received);
    const request = await incomingRequest(supplierId, [{ itemId: received, requested: 10 }]);

    const [start, receipt] = await Promise.allSettled([
      startCount(runtime, keeper.actor),
      receiveRequest(runtime, request.requestId, { lines: [{ line_id: request.lineIds[0], received: 4 }] }, keeper.actor),
    ]);

    expect(start.status).toBe("fulfilled");
    if (start.status === "fulfilled") {
      expect(start.value.created).toBe(false);
      expect(start.value.count.id).toBe(countId);
    }
    expect(receipt.status).toBe("fulfilled");
    expect(await openCountCount()).toBe(1);
    const after = await countLineRow(countId, received);
    expect(after.storage).toBe(4);
    expect(after.confirmed).toBe(false);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect((await requestLineRow(request.lineIds[0])).received).toBe(4);
    expect(await events("receive-line")).toHaveLength(1);
  });

  it("a receipt and a stale save cannot both win", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const counted = await item("Race Save", supplierId);
    const countId = await fixture.count({ count_date: stocktakeDate(), status: "open", started_by: keeper.userId });
    await fixture.countLine(countId, counted, { shelf: 0, storage: 0, confirmed: true });
    const before = await countLineRow(countId, counted);
    const request = await incomingRequest(supplierId, [{ itemId: counted, requested: 10 }]);

    const [save, receipt] = await Promise.allSettled([
      saveLine(runtime, countId, counted, { revision: before.revision, shelf: 5, storage: 5 }, keeper.actor),
      receiveRequest(runtime, request.requestId, { lines: [{ line_id: request.lineIds[0], received: 4 }] }, keeper.actor),
    ]);

    expect(receipt.status).toBe("fulfilled");
    const after = await countLineRow(countId, counted);
    if (save.status === "fulfilled") {
      expect(after.storage).toBe(9);
      expect(after.revision).toBe(before.revision + 2);
    } else {
      expect(save.reason).toMatchObject({ code: "line_changed" });
      expect(after.storage).toBe(4);
      expect(after.revision).toBe(before.revision + 1);
    }
    expect(after.confirmed).toBe(false);
    expect((await requestLineRow(request.lineIds[0])).received).toBe(4);
    expect(await events("receive-line")).toHaveLength(1);
  });

  it("a multi-line receipt writes nothing when one line is already finished", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const finished = await item("Race Finished", supplierId);
    const open = await item("Race Open", supplierId);
    const request = await incomingRequest(supplierId, [
      { itemId: finished, requested: 5 },
      { itemId: open, requested: 5 },
    ]);
    await owner.query(
      "UPDATE staycrew.stocktake_request_lines SET received = 5, received_by = $2 WHERE id = $1",
      [request.lineIds[0], keeper.userId],
    );
    const countId = await fixture.count({ count_date: stocktakeDate(), status: "open", started_by: keeper.userId });
    await fixture.countLine(countId, open, { shelf: 0, storage: 0, confirmed: true });

    const error = await receiveRequest(runtime, request.requestId, {
      lines: [
        { line_id: request.lineIds[0], received: 5 },
        { line_id: request.lineIds[1], received: 5 },
      ],
    }, keeper.actor).catch((value: unknown) => value);

    expect(error).toMatchObject({ code: "line_finished", details: { line_ids: [request.lineIds[0]] } });
    expect((await requestLineRow(request.lineIds[1])).received).toBeNull();
    expect((await countLineRow(countId, open)).storage).toBe(0);
    expect(await events("receive-line")).toHaveLength(0);
    expect(await requestStatus(request.requestId)).toBe("incoming");
  });
});

describe("Adjustment and receipt races", () => {
  it("an adjustment and a receipt serialize without losing either", async () => {
    const keeper = await storekeeper();
    const { userId: purchasingId, actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const counted = await item("Race Adjust", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId: counted, requested: 10 }]);

    const [adjustment, receipt] = await Promise.allSettled([
      adjustLine(runtime, request.requestId, request.lineIds[0], { quantity: 6, reason: "Damaged in transit" }, purchasingActor),
      receiveRequest(runtime, request.requestId, { lines: [{ line_id: request.lineIds[0], received: 5 }] }, keeper.actor),
    ]);

    // A recorded receipt finishes the line, so the adjustment either lands
    // first or is refused. Both orders keep one receipt and one decision.
    expect(receipt.status).toBe("fulfilled");
    const line = await requestLineRow(request.lineIds[0]);
    expect(line.received).toBe(5);
    expect(line.received_by).toBe(keeper.userId);
    expect(await events("receive-line")).toHaveLength(1);
    const adjustEvents = await events("adjust-line");
    if (adjustment.status === "fulfilled") {
      expect(line.confirmed).toBe(6);
      expect(adjustEvents).toHaveLength(1);
      expect(adjustEvents[0]).toMatchObject({ actor_id: purchasingId, via: "web" });
      // The adjustment's own response is a snapshot taken before the receipt
      // committed; the stored row above is the final state.
      const detail = adjustment.value.lines.find((entry) => entry.id === request.lineIds[0]);
      expect(detail).toMatchObject({ confirmed: 6, expected: 6 });
    } else {
      // A receipt on the only line also settles the request, so the refusal is
      // either the finished line or the no-longer-incoming request.
      expect(["line_finished", "not_incoming"]).toContain((adjustment.reason as { code: string }).code);
      expect(line.confirmed).toBeNull();
      expect(adjustEvents).toHaveLength(0);
    }
  });
});

describe("Attachment and purge races", () => {
  it("an expired unattached evidence image is purged and never attached", async () => {
    const { userId: purchasingId, actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const counted = await item("Race Expired Evidence", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId: counted, requested: 10 }]);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const imageId = await fixture.image({
      kind: "order_evidence",
      request_line_id: request.lineIds[0],
      created_by: purchasingId,
      stored_at: new Date().toISOString(),
      created_at: old,
    });
    const image = await imageRow(imageId);
    await storage.put(image.object_key, jpeg(), "image/jpeg");

    const [adjustment, purge] = await Promise.allSettled([
      adjustLine(runtime, request.requestId, request.lineIds[0], {
        quantity: 6, reason: "Damaged in transit", evidence_image_id: imageId,
      }, purchasingActor),
      purgeImages(runtime, storage, { auditSink: () => {} }),
    ]);

    expect(adjustment).toMatchObject({ status: "rejected", reason: { code: "image_unavailable" } });
    expect(purge.status).toBe("fulfilled");
    if (purge.status === "fulfilled") expect(purge.value.deleted).toBe(1);
    const after = await imageRow(imageId);
    expect(after.attached_at).toBeNull();
    expect(after.purged_at).not.toBeNull();
    expect(await storage.get(image.object_key)).toBeNull();
    expect((await requestLineRow(request.lineIds[0])).confirmed).toBeNull();
  });

  it("a fresh attached evidence image survives a concurrent purge", async () => {
    const { userId: purchasingId, actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const counted = await item("Race Fresh Evidence", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId: counted, requested: 10 }]);
    const imageId = await fixture.image({
      kind: "order_evidence",
      request_line_id: request.lineIds[0],
      created_by: purchasingId,
      stored_at: new Date().toISOString(),
    });
    const image = await imageRow(imageId);
    await storage.put(image.object_key, jpeg(), "image/jpeg");

    const [adjustment, purge] = await Promise.allSettled([
      adjustLine(runtime, request.requestId, request.lineIds[0], {
        quantity: 6, reason: "Damaged in transit", evidence_image_id: imageId,
      }, purchasingActor),
      purgeImages(runtime, storage, { auditSink: () => {} }),
    ]);

    expect(adjustment.status).toBe("fulfilled");
    expect(purge.status).toBe("fulfilled");
    if (purge.status === "fulfilled") expect(purge.value.deleted).toBe(0);
    const after = await imageRow(imageId);
    expect(after.attached_at).not.toBeNull();
    expect(after.purged_at).toBeNull();
    expect(await storage.get(image.object_key)).not.toBeNull();
    expect((await requestLineRow(request.lineIds[0])).confirmed).toBe(6);
  });
});

describe("Permanent records", () => {
  it("replays the stored submission after later Catalogue edits and writes nothing new", async () => {
    const supplierId = await fixture.supplier({ order_days: [1] });
    const counted = await item("Replay Item", supplierId);
    const ready = await readyCount(counted);

    const first = await submitCount(runtime, ready.countId, ready.actor);
    const eventsAfterFirst = (await events()).length;
    const requestsAfterFirst = await requestCount();
    await owner.query("UPDATE staycrew.stocktake_items SET par = 99, name = 'Renamed' WHERE id = $1", [counted]);

    const second = await submitCount(runtime, ready.countId, ready.actor);

    expect(second).toEqual(first);
    expect((await events()).length).toBe(eventsAfterFirst);
    expect(await requestCount()).toBe(requestsAfterFirst);
    const snapshot = (await owner.query(
      "SELECT par, shortage FROM staycrew.stocktake_count_lines WHERE count_id = $1 AND item_id = $2",
      [ready.countId, counted],
    )).rows[0];
    expect(snapshot).toMatchObject({ par: 10, shortage: 10 });
  });
});
