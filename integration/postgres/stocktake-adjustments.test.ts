import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildApp } from "../../src/build-app.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../src/auth/session.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import { getCount } from "../../src/features/stocktake/counts.ts";
import { StocktakeAccessError, StocktakeError } from "../../src/features/stocktake/errors.ts";
import { readImage, uploadEvidence } from "../../src/features/stocktake/images.ts";
import { adjustLine, readRequestDetail } from "../../src/features/stocktake/requests.ts";
import { stocktakeDate } from "../../src/features/stocktake/schedule.ts";
import { createInMemoryImageStorage } from "../../src/features/stocktake/storage.ts";
import type { RequestDetail, StocktakeActor } from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);
const storage = createInMemoryImageStorage();

let app: ReturnType<typeof buildApp>;
let sourceDay = 0;

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-adjustments-fixture-only";
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1"), appDatabase.query("SELECT 1")]);
  app = buildApp({ db: appDatabase, imageStorage: storage });
});

beforeEach(async () => {
  sourceDay = 0;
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

function actor(userId: number, role: Role = "purchasing"): StocktakeActor {
  return { userId, role, via: "web" };
}

async function purchasing(): Promise<{ userId: number; actor: StocktakeActor }> {
  const userId = await fixture.user("purchasing");
  return { userId, actor: actor(userId) };
}

async function eventCount(): Promise<number> {
  return Number((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_events")).rows[0].count);
}

async function requestStatus(requestId: number): Promise<string> {
  return (await owner.query<{ status: string }>(
    "SELECT status FROM staycrew.stocktake_requests WHERE id = $1",
    [requestId],
  )).rows[0].status;
}

async function lineRow(lineId: number): Promise<{ confirmed: number | null; drop_reason: string | null; received: number | null }> {
  return (await owner.query<{ confirmed: number | null; drop_reason: string | null; received: number | null }>(
    "SELECT confirmed, drop_reason, received FROM staycrew.stocktake_request_lines WHERE id = $1",
    [lineId],
  )).rows[0];
}

async function itemFollowUp(itemId: number): Promise<string | null> {
  return (await owner.query<{ follow_up_since: string | null }>(
    "SELECT follow_up_since::text AS follow_up_since FROM staycrew.stocktake_items WHERE id = $1",
    [itemId],
  )).rows[0].follow_up_since;
}

async function imageRow(imageId: number): Promise<{ attached_at: string | null; event_id: number | null; deleted_at: string | null }> {
  return (await owner.query<{ attached_at: string | null; event_id: number | null; deleted_at: string | null }>(
    "SELECT attached_at, event_id, deleted_at FROM staycrew.stocktake_images WHERE id = $1",
    [imageId],
  )).rows[0];
}

async function item(name: string, supplierId: number | null, par = 10): Promise<number> {
  return fixture.item({ name, supplier_id: supplierId, par, high_to_pct: 0 });
}

function sourceDate(): string {
  sourceDay += 1;
  return new Date(Date.UTC(2030, 2, sourceDay)).toISOString().slice(0, 10);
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

describe("Adjustment rules", () => {
  it("lowers the confirmed quantity and the next count orders the difference (AC-18)", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Shampoo", supplierId, 70);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);

    const detail = await adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "Supplier only has 8",
    }, buyer.actor);
    expect(detail.lines[0]).toMatchObject({ requested: 10, confirmed: 8, expected: 8, finished: false });

    const storekeeperId = await fixture.user("storekeeper");
    const countId = await fixture.count({ status: "open", started_by: storekeeperId });
    await fixture.countLine(countId, itemId, {
      shelf: 60, storage: 0, confirmed: true, counted_by: storekeeperId, counted_at: new Date().toISOString(),
    });
    const count = await getCount(runtime, countId, actor(storekeeperId, "storekeeper"));
    const line = count.lines.find((entry) => entry.item_id === itemId)!;
    expect(line.incoming).toBe(8);
    expect(line.preview_order).toBe(2);
  });

  it("refuses an increase", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Conditioner", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    await expect(adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 11, reason: "More please",
    }, buyer.actor)).rejects.toMatchObject({
      code: "invalid_input",
      details: { fields: [{ field: "quantity" }] },
    });
    expect((await lineRow(request.lineIds[0])).confirmed).toBeNull();
  });

  it("changes nothing when the same value is repeated", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Towels", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    await adjustLine(runtime, request.requestId, request.lineIds[0], { quantity: 8, reason: "Short" }, buyer.actor);
    const before = await eventCount();
    const detail = await adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "Short again",
    }, buyer.actor);
    expect(detail.lines[0].confirmed).toBe(8);
    expect(await eventCount()).toBe(before);
  });

  it("requires a reason", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Soap", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    await expect(adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "   ",
    }, buyer.actor)).rejects.toMatchObject({
      code: "invalid_input",
      details: { fields: [{ field: "reason" }] },
    });
  });

  it("refuses a request that is not incoming", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Bleach", supplierId);
    const countId = await fixture.count({ count_date: sourceDate(), status: "submitted" });
    const requestId = await fixture.request({ supplier_id: supplierId, status: "pending", count_id: countId });
    const lineId = await fixture.requestLine(requestId, itemId, { requested: 10, source_count_id: countId });
    await expect(adjustLine(runtime, requestId, lineId, { quantity: 8, reason: "Short" }, buyer.actor))
      .rejects.toMatchObject({ code: "not_incoming", details: { status: "pending" } });
  });

  it("refuses a dropped, received or zero line", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Paper", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const lineId = request.lineIds[0];
    await owner.query("UPDATE staycrew.stocktake_request_lines SET drop_reason = $2 WHERE id = $1", [lineId, "Not needed"]);
    await expect(adjustLine(runtime, request.requestId, lineId, { quantity: 8, reason: "Short" }, buyer.actor))
      .rejects.toMatchObject({ code: "line_finished", details: { line_ids: [lineId] } });
    await owner.query("UPDATE staycrew.stocktake_request_lines SET drop_reason = NULL, received = 3, received_by = $2, received_at = clock_timestamp() WHERE id = $1", [lineId, buyer.userId]);
    await expect(adjustLine(runtime, request.requestId, lineId, { quantity: 2, reason: "Short" }, buyer.actor))
      .rejects.toMatchObject({ code: "line_finished", details: { line_ids: [lineId] } });
    await owner.query("UPDATE staycrew.stocktake_request_lines SET received = NULL, received_by = NULL, received_at = NULL, confirmed = 0 WHERE id = $1", [lineId]);
    await expect(adjustLine(runtime, request.requestId, lineId, { quantity: 0, reason: "Short" }, buyer.actor))
      .rejects.toMatchObject({ code: "line_finished", details: { line_ids: [lineId] } });
  });

  it("refuses a line from another request", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("First", supplierId);
    const second = await item("Second", supplierId);
    const requestA = await incomingRequest(supplierId, [{ itemId: first, requested: 10 }]);
    const requestB = await incomingRequest(supplierId, [{ itemId: second, requested: 10 }]);
    await expect(adjustLine(runtime, requestA.requestId, requestB.lineIds[0], {
      quantity: 8, reason: "Short",
    }, buyer.actor)).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses actors other than Purchasing", async () => {
    const supplierId = await fixture.supplier();
    const itemId = await item("Role", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const storekeeperId = await fixture.user("storekeeper");
    await expect(adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "Short",
    }, actor(storekeeperId, "storekeeper"))).rejects.toBeInstanceOf(StocktakeAccessError);
    await expect(uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), actor(storekeeperId, "storekeeper")))
      .rejects.toBeInstanceOf(StocktakeAccessError);
  });

  it("sets follow-up on the item", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Follow", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    await adjustLine(runtime, request.requestId, request.lineIds[0], { quantity: 8, reason: "Short" }, buyer.actor);
    expect(await itemFollowUp(itemId)).toBe(stocktakeDate());
  });

  it("zero finishes the line and closes an entirely undelivered request", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Zero One", supplierId);
    const second = await item("Zero Two", supplierId);
    const request = await incomingRequest(supplierId, [
      { itemId: first, requested: 10 },
      { itemId: second, requested: 4 },
    ]);
    const afterFirst = await adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 0, reason: "Out of stock",
    }, buyer.actor);
    expect(afterFirst.status).toBe("incoming");
    expect(afterFirst.lines[0].finished).toBe(true);
    expect(afterFirst.lines[1].finished).toBe(false);
    const afterSecond = await adjustLine(runtime, request.requestId, request.lineIds[1], {
      quantity: 0, reason: "Out of stock",
    }, buyer.actor);
    expect(afterSecond.status).toBe("closed");
    expect(afterSecond.lines.every((line) => line.finished)).toBe(true);
    expect(await requestStatus(request.requestId)).toBe("closed");
  });

  it("exposes the reason and evidence through the read model", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Read Model", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const evidence = await uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), buyer.actor);
    await adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "Supplier short", evidence_image_id: evidence.image_id,
    }, buyer.actor);
    const detail = await readRequestDetail(runtime, request.requestId);
    expect(detail.lines[0].adjustments).toMatchObject([{
      from: 10, to: 8, reason: "Supplier short", image_id: evidence.image_id,
    }]);
    expect(detail.timeline.some((entry) => entry.action === "adjust-line")).toBe(true);
  });
});

describe("Evidence", () => {
  it("attaches evidence to the adjustment and serves it to every role", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Evidence", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const evidence = await uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), buyer.actor);
    expect((await imageRow(evidence.image_id)).attached_at).toBeNull();

    const detail = await adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "Supplier short", evidence_image_id: evidence.image_id,
    }, buyer.actor);
    expect(detail.lines[0].adjustments[0]).toMatchObject({ from: 10, to: 8, image_id: evidence.image_id });
    const row = await imageRow(evidence.image_id);
    expect(row.attached_at).not.toBeNull();
    expect(row.event_id).not.toBeNull();

    const storekeeperId = await fixture.user("storekeeper");
    const image = await readImage(runtime, storage, evidence.image_id, actor(storekeeperId, "storekeeper"));
    expect(image.bytes.length).toBe(jpeg().length);
    expect(image.cacheControl).toBe("private, no-store");
  });

  it("refuses evidence for another line", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Evidence One", supplierId);
    const second = await item("Evidence Two", supplierId);
    const request = await incomingRequest(supplierId, [
      { itemId: first, requested: 10 },
      { itemId: second, requested: 10 },
    ]);
    const evidence = await uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), buyer.actor);
    await expect(adjustLine(runtime, request.requestId, request.lineIds[1], {
      quantity: 8, reason: "Short", evidence_image_id: evidence.image_id,
    }, buyer.actor)).rejects.toMatchObject({ code: "image_unavailable" });
  });

  it("refuses evidence uploaded by another person", async () => {
    const first = await purchasing();
    const second = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Evidence Person", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const evidence = await uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), first.actor);
    await expect(adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "Short", evidence_image_id: evidence.image_id,
    }, second.actor)).rejects.toMatchObject({ code: "image_unavailable" });
  });

  it("refuses expired evidence", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Evidence Expired", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const evidence = await uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), buyer.actor);
    await owner.query("UPDATE staycrew.stocktake_images SET created_at = clock_timestamp() - interval '25 hours' WHERE id = $1", [evidence.image_id]);
    await expect(adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "Short", evidence_image_id: evidence.image_id,
    }, buyer.actor)).rejects.toMatchObject({ code: "image_unavailable" });
  });

  it("refuses deleted evidence", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Evidence Deleted", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const evidence = await uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), buyer.actor);
    await owner.query("UPDATE staycrew.stocktake_images SET deleted_at = clock_timestamp() WHERE id = $1", [evidence.image_id]);
    await expect(adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "Short", evidence_image_id: evidence.image_id,
    }, buyer.actor)).rejects.toMatchObject({ code: "image_unavailable" });
  });

  it("refuses reused evidence", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Evidence Reused", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const evidence = await uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), buyer.actor);
    await adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 8, reason: "Short", evidence_image_id: evidence.image_id,
    }, buyer.actor);
    await expect(adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 6, reason: "Shorter", evidence_image_id: evidence.image_id,
    }, buyer.actor)).rejects.toMatchObject({ code: "image_unavailable" });
  });

  it("leaves evidence hidden when the adjustment fails", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Evidence Hidden", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const evidence = await uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), buyer.actor);
    await expect(adjustLine(runtime, request.requestId, request.lineIds[0], {
      quantity: 11, reason: "More", evidence_image_id: evidence.image_id,
    }, buyer.actor)).rejects.toMatchObject({ code: "invalid_input" });
    expect((await imageRow(evidence.image_id)).attached_at).toBeNull();
    const storekeeperId = await fixture.user("storekeeper");
    await expect(readImage(runtime, storage, evidence.image_id, actor(storekeeperId, "storekeeper")))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses an evidence upload for a pending request or a finished line", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Evidence State", supplierId);
    const countId = await fixture.count({ count_date: sourceDate(), status: "submitted" });
    const pendingId = await fixture.request({ supplier_id: supplierId, status: "pending", count_id: countId });
    const pendingLine = await fixture.requestLine(pendingId, itemId, { requested: 10, source_count_id: countId });
    await expect(uploadEvidence(runtime, storage, pendingId, pendingLine, jpeg(), buyer.actor))
      .rejects.toMatchObject({ code: "not_incoming", details: { status: "pending" } });

    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    await owner.query("UPDATE staycrew.stocktake_request_lines SET drop_reason = $2 WHERE id = $1", [request.lineIds[0], "Not needed"]);
    await expect(uploadEvidence(runtime, storage, request.requestId, request.lineIds[0], jpeg(), buyer.actor))
      .rejects.toMatchObject({ code: "line_finished", details: { line_ids: [request.lineIds[0]] } });
  });
});

describe("Adjustment routes through buildApp", () => {
  it("adjusts and uploads evidence over HTTP with the documented shapes", async () => {
    const buyer = await purchasing();
    const storekeeperId = await fixture.user("storekeeper");
    const supplierId = await fixture.supplier();
    const itemId = await item("Route Adjust", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const headers = { cookie: cookie(buyer.userId, "purchasing") };
    const url = `/api/stocktake/requests/${request.requestId}/lines/${request.lineIds[0]}`;

    const signedOut = await app.inject({ method: "PUT", url: `${url}/confirmed`, payload: { quantity: 8, reason: "Short" } });
    expect(signedOut.statusCode).toBe(401);
    const refused = await app.inject({
      method: "PUT", url: `${url}/confirmed`,
      headers: { cookie: cookie(storekeeperId, "storekeeper") }, payload: { quantity: 8, reason: "Short" },
    });
    expect(refused.statusCode).toBe(403);

    const uploaded = await app.inject({
      method: "POST", url: `${url}/evidence`,
      headers: { ...headers, "content-type": "image/jpeg" }, payload: jpeg(),
    });
    expect(uploaded.statusCode).toBe(201);
    const evidence = uploaded.json() as { image_id: number };
    expect(Object.keys(evidence)).toEqual(["image_id"]);

    const adjusted = await app.inject({
      method: "PUT", url: `${url}/confirmed`, headers,
      payload: { quantity: 8, reason: "Supplier short", evidence_image_id: evidence.image_id },
    });
    expect(adjusted.statusCode).toBe(200);
    const detail = adjusted.json() as RequestDetail;
    expect(detail.lines[0]).toMatchObject({ requested: 10, confirmed: 8, expected: 8 });
    expect(detail.lines[0].adjustments[0]).toMatchObject({ from: 10, to: 8, image_id: evidence.image_id });

    const increase = await app.inject({
      method: "PUT", url: `${url}/confirmed`, headers, payload: { quantity: 9, reason: "More" },
    });
    expect(increase.statusCode).toBe(400);
    expect(increase.json()).toMatchObject({ code: "invalid_input" });

    const missingReason = await app.inject({
      method: "PUT", url: `${url}/confirmed`, headers, payload: { quantity: 6 },
    });
    expect(missingReason.statusCode).toBe(400);
    expect(missingReason.json()).toMatchObject({ code: "invalid_input" });

    const wrongType = await app.inject({
      method: "POST", url: `${url}/evidence`,
      headers: { ...headers, "content-type": "text/plain" }, payload: "not an image",
    });
    expect(wrongType.statusCode).toBe(415);
    expect(wrongType.json()).toMatchObject({ code: "image_type" });

    const tooLarge = await app.inject({
      method: "POST", url: `${url}/evidence`,
      headers: { ...headers, "content-type": "image/jpeg" },
      payload: Buffer.alloc(4 * 1024 * 1024 + 1),
    });
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json()).toMatchObject({ code: "image_too_large" });
  });

  it("returns not_incoming, line_finished and image_unavailable over HTTP", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Route States", supplierId);
    const countId = await fixture.count({ count_date: sourceDate(), status: "submitted" });
    const pendingId = await fixture.request({ supplier_id: supplierId, status: "pending", count_id: countId });
    const pendingLine = await fixture.requestLine(pendingId, itemId, { requested: 10, source_count_id: countId });
    const headers = { cookie: cookie(buyer.userId, "purchasing") };

    const notIncoming = await app.inject({
      method: "PUT", url: `/api/stocktake/requests/${pendingId}/lines/${pendingLine}/confirmed`,
      headers, payload: { quantity: 8, reason: "Short" },
    });
    expect(notIncoming.statusCode).toBe(409);
    expect(notIncoming.json()).toMatchObject({ code: "not_incoming", status: "pending" });

    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    await owner.query("UPDATE staycrew.stocktake_request_lines SET drop_reason = $2 WHERE id = $1", [request.lineIds[0], "Not needed"]);
    const finished = await app.inject({
      method: "PUT", url: `/api/stocktake/requests/${request.requestId}/lines/${request.lineIds[0]}/confirmed`,
      headers, payload: { quantity: 8, reason: "Short" },
    });
    expect(finished.statusCode).toBe(409);
    expect(finished.json()).toMatchObject({ code: "line_finished", line_ids: [request.lineIds[0]] });

    const target = await incomingRequest(supplierId, [
      { itemId: await item("Route Target One", supplierId), requested: 10 },
      { itemId: await item("Route Target Two", supplierId), requested: 10 },
    ]);
    const evidence = await uploadEvidence(runtime, storage, target.requestId, target.lineIds[0], jpeg(), buyer.actor);
    const unavailable = await app.inject({
      method: "PUT", url: `/api/stocktake/requests/${target.requestId}/lines/${target.lineIds[1]}/confirmed`,
      headers, payload: { quantity: 8, reason: "Short", evidence_image_id: evidence.image_id },
    });
    expect(unavailable.statusCode).toBe(409);
    expect(unavailable.json()).toMatchObject({ code: "image_unavailable" });
  });

  it("returns 503 when image storage is not injected", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Route No Storage", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    const noStorageDb = new PostgresDatabase(inject("postgresRuntimeUrl"));
    const noStorage = buildApp({ db: noStorageDb });
    try {
      const response = await noStorage.inject({
        method: "POST",
        url: `/api/stocktake/requests/${request.requestId}/lines/${request.lineIds[0]}/evidence`,
        headers: { cookie: cookie(buyer.userId, "purchasing"), "content-type": "image/jpeg" },
        payload: jpeg(),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: "image_storage_unavailable" });
    } finally {
      await noStorage.close();
    }
  });
});
