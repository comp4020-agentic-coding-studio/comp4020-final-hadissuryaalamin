import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildApp } from "../../src/build-app.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../src/auth/session.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import { getCount, saveLine } from "../../src/features/stocktake/counts.ts";
import { StocktakeAccessError } from "../../src/features/stocktake/errors.ts";
import { adjustLine, receiveRequest } from "../../src/features/stocktake/requests.ts";
import { stocktakeDate } from "../../src/features/stocktake/schedule.ts";
import type { StocktakeActor } from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

let app: ReturnType<typeof buildApp>;
let sourceDay = 0;

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-receipts-fixture-only";
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1"), appDatabase.query("SELECT 1")]);
  app = buildApp({ db: appDatabase });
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

async function eventCount(): Promise<number> {
  return Number((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_events")).rows[0].count);
}

async function requestStatus(requestId: number): Promise<string> {
  return (await owner.query<{ status: string }>(
    "SELECT status FROM staycrew.stocktake_requests WHERE id = $1",
    [requestId],
  )).rows[0].status;
}

async function lineRow(lineId: number): Promise<{
  confirmed: number | null;
  received: number | null;
  received_by: number | null;
  received_at: string | null;
  drop_reason: string | null;
}> {
  return (await owner.query<{
    confirmed: number | null;
    received: number | null;
    received_by: number | null;
    received_at: string | null;
    drop_reason: string | null;
  }>(
    `SELECT confirmed, received, received_by, received_at::text AS received_at, drop_reason
     FROM staycrew.stocktake_request_lines WHERE id = $1`,
    [lineId],
  )).rows[0];
}

async function itemFollowUp(itemId: number): Promise<string | null> {
  return (await owner.query<{ follow_up_since: string | null }>(
    "SELECT follow_up_since::text AS follow_up_since FROM staycrew.stocktake_items WHERE id = $1",
    [itemId],
  )).rows[0].follow_up_since;
}

async function countLineRow(countId: number, itemId: number): Promise<{
  storage: number | null;
  confirmed: boolean;
  revision: number;
}> {
  return (await owner.query<{ storage: number | null; confirmed: boolean; revision: number }>(
    "SELECT storage, confirmed, revision FROM staycrew.stocktake_count_lines WHERE count_id = $1 AND item_id = $2",
    [countId, itemId],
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

async function openCount(itemId: number, values: { shelf: number | null; storage: number | null; confirmed: boolean }): Promise<number> {
  const countId = await fixture.count({ count_date: stocktakeDate(), status: "open" });
  await fixture.countLine(countId, itemId, values);
  return countId;
}

describe("Receipts", () => {
  it("receives one line and leaves the other incoming (AC-11)", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const shampoo = await item("Shampoo", supplierId);
    const conditioner = await item("Conditioner", supplierId);
    const request = await incomingRequest(supplierId, [
      { itemId: shampoo, requested: 10 },
      { itemId: conditioner, requested: 5 },
    ]);

    const first = await receiveRequest(
      runtime,
      request.requestId,
      { lines: [{ line_id: request.lineIds[0], received: 10 }] },
      keeper.actor,
    );
    expect(first.status).toBe("incoming");
    expect(first.partly_received).toBe(true);
    const shampooLine = first.lines.find((line) => line.id === request.lineIds[0]);
    const conditionerLine = first.lines.find((line) => line.id === request.lineIds[1]);
    expect(shampooLine?.received).toBe(10);
    expect(shampooLine?.short).toBe(0);
    expect(shampooLine?.received_by).toEqual({ user_id: keeper.userId, username: expect.any(String) });
    expect(shampooLine?.received_at).toEqual(expect.any(String));
    expect(conditionerLine?.received).toBeNull();
    expect(conditionerLine?.finished).toBe(false);

    const second = await receiveRequest(
      runtime,
      request.requestId,
      { lines: [{ line_id: request.lineIds[1], received: 5 }] },
      keeper.actor,
    );
    expect(second.status).toBe("received");
    expect(second.partly_received).toBe(false);
    expect(second.lines.every((line) => line.finished)).toBe(true);
  });

  it("records Short from the approved quantity and adds the receipt to stock (AC-12)", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const itemId = await item("Short Rice", supplierId);
    const countId = await openCount(itemId, { shelf: 5, storage: 3, confirmed: true });
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);

    const detail = await receiveRequest(
      runtime,
      request.requestId,
      { lines: [{ line_id: request.lineIds[0], received: 8 }] },
      keeper.actor,
    );
    expect(detail.lines[0].received).toBe(8);
    expect(detail.lines[0].short).toBe(2);
    expect(detail.status).toBe("received");

    const count = await getCount(runtime, countId, keeper.actor);
    const line = count.lines.find((candidate) => candidate.item_id === itemId);
    expect(line?.incoming).toBe(0);
    expect(line?.storage).toBe(11);
    expect(line?.confirmed).toBe(false);
  });

  it("records no Short when the confirmed quantity arrived (AC-12)", async () => {
    const keeper = await storekeeper();
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const itemId = await item("Confirmed Rice", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    await adjustLine(runtime, request.requestId, request.lineIds[0], { quantity: 8, reason: "Supplier short" }, buyer.actor);

    const detail = await receiveRequest(
      runtime,
      request.requestId,
      { lines: [{ line_id: request.lineIds[0], received: 8 }] },
      keeper.actor,
    );
    expect(detail.lines[0].confirmed).toBe(8);
    expect(detail.lines[0].received).toBe(8);
    expect(detail.lines[0].short).toBe(0);
  });

  it("accepts overdelivery and adds all of it to stock", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const itemId = await item("Overdelivered Rice", supplierId);
    const countId = await openCount(itemId, { shelf: 5, storage: 3, confirmed: true });
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);

    const detail = await receiveRequest(
      runtime,
      request.requestId,
      { lines: [{ line_id: request.lineIds[0], received: 12 }] },
      keeper.actor,
    );
    expect(detail.lines[0].received).toBe(12);
    expect(detail.lines[0].short).toBe(0);
    const line = (await getCount(runtime, countId, keeper.actor)).lines.find((candidate) => candidate.item_id === itemId);
    expect(line?.storage).toBe(15);
  });

  it("finishes a line received as zero and closes a request where nothing arrived", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const itemId = await item("Zero Rice", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);

    const detail = await receiveRequest(
      runtime,
      request.requestId,
      { lines: [{ line_id: request.lineIds[0], received: 0 }] },
      keeper.actor,
    );
    expect(detail.lines[0].received).toBe(0);
    expect(detail.lines[0].short).toBe(10);
    expect(detail.lines[0].finished).toBe(true);
    expect(detail.status).toBe("closed");
    expect(await itemFollowUp(itemId)).toBe(stocktakeDate());
  });

  it("refuses a repeated receipt and keeps the saved state", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const itemId = await item("Repeated Rice", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    await receiveRequest(runtime, request.requestId, { lines: [{ line_id: request.lineIds[0], received: 5 }] }, keeper.actor);
    const events = await eventCount();

    await expect(receiveRequest(
      runtime,
      request.requestId,
      { lines: [{ line_id: request.lineIds[0], received: 5 }] },
      keeper.actor,
    )).rejects.toMatchObject({ code: "line_finished", details: { line_ids: [request.lineIds[0]] } });
    expect((await lineRow(request.lineIds[0])).received).toBe(5);
    expect(await eventCount()).toBe(events);
  });

  it("validates every line before saving any", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const valid = await item("Valid Rice", supplierId);
    const dropped = await item("Dropped Rice", supplierId);
    const request = await incomingRequest(supplierId, [
      { itemId: valid, requested: 10 },
      { itemId: dropped, requested: 10 },
    ]);
    await owner.query("UPDATE staycrew.stocktake_request_lines SET drop_reason = 'Out of stock' WHERE id = $1", [request.lineIds[1]]);
    const events = await eventCount();

    await expect(receiveRequest(
      runtime,
      request.requestId,
      {
        lines: [
          { line_id: request.lineIds[0], received: 10 },
          { line_id: request.lineIds[1], received: 10 },
        ],
      },
      keeper.actor,
    )).rejects.toMatchObject({ code: "line_finished", details: { line_ids: [request.lineIds[1]] } });
    expect((await lineRow(request.lineIds[0])).received).toBeNull();
    expect(await eventCount()).toBe(events);
    expect(await requestStatus(request.requestId)).toBe("incoming");
  });

  it("refuses a pending request, a line from another request and duplicate line ids", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const itemId = await item("Pending Rice", supplierId);
    const countId = await fixture.count({ count_date: sourceDate(), status: "submitted" });
    const pendingId = await fixture.request({ supplier_id: supplierId, status: "pending", count_id: countId });
    const pendingLine = await fixture.requestLine(pendingId, itemId, { requested: 10, source_count_id: countId });
    await expect(receiveRequest(runtime, pendingId, { lines: [{ line_id: pendingLine, received: 1 }] }, keeper.actor))
      .rejects.toMatchObject({ code: "not_incoming", details: { status: "pending" } });

    const first = await incomingRequest(supplierId, [{ itemId: await item("First Rice", supplierId), requested: 10 }]);
    const second = await incomingRequest(supplierId, [{ itemId: await item("Second Rice", supplierId), requested: 10 }]);
    await expect(receiveRequest(runtime, first.requestId, { lines: [{ line_id: second.lineIds[0], received: 1 }] }, keeper.actor))
      .rejects.toMatchObject({ code: "not_found" });

    await expect(receiveRequest(
      runtime,
      first.requestId,
      {
        lines: [
          { line_id: first.lineIds[0], received: 1 },
          { line_id: first.lineIds[0], received: 2 },
        ],
      },
      keeper.actor,
    )).rejects.toMatchObject({ code: "invalid_input" });
    expect((await lineRow(first.lineIds[0])).received).toBeNull();
  });

  it("refuses actors other than Storekeeper", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const request = await incomingRequest(supplierId, [{ itemId: await item("Role Rice", supplierId), requested: 10 }]);
    await expect(receiveRequest(runtime, request.requestId, { lines: [{ line_id: request.lineIds[0], received: 1 }] }, buyer.actor))
      .rejects.toBeInstanceOf(StocktakeAccessError);
    await expect(receiveRequest(runtime, request.requestId, { lines: [{ line_id: request.lineIds[0], received: 1 }] }, actor(0, "admin")))
      .rejects.toBeInstanceOf(StocktakeAccessError);
  });

  it("sets follow-up on a Short item", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const itemId = await item("Follow Up Rice", supplierId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);
    await receiveRequest(runtime, request.requestId, { lines: [{ line_id: request.lineIds[0], received: 6 }] }, keeper.actor);
    expect(await itemFollowUp(itemId)).toBe(stocktakeDate());
  });

  it("adds the receipt to a nonblank open-count storage and forces a recheck", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const itemId = await item("Open Count Rice", supplierId);
    const countId = await openCount(itemId, { shelf: 5, storage: 3, confirmed: true });
    const before = await countLineRow(countId, itemId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);

    await receiveRequest(runtime, request.requestId, { lines: [{ line_id: request.lineIds[0], received: 4 }] }, keeper.actor);
    const after = await countLineRow(countId, itemId);
    expect(after.storage).toBe(7);
    expect(after.confirmed).toBe(false);
    expect(after.revision).toBeGreaterThan(before.revision);

    await expect(saveLine(
      runtime,
      countId,
      itemId,
      { shelf: 5, storage: 3, revision: before.revision },
      keeper.actor,
    )).rejects.toMatchObject({ code: "line_changed" });
  });

  it("leaves an empty open-count storage empty and still forces a recheck", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const itemId = await item("Empty Storage Rice", supplierId);
    const countId = await openCount(itemId, { shelf: 5, storage: null, confirmed: false });
    const before = await countLineRow(countId, itemId);
    const request = await incomingRequest(supplierId, [{ itemId, requested: 10 }]);

    await receiveRequest(runtime, request.requestId, { lines: [{ line_id: request.lineIds[0], received: 4 }] }, keeper.actor);
    const after = await countLineRow(countId, itemId);
    expect(after.storage).toBeNull();
    expect(after.confirmed).toBe(false);
    expect(after.revision).toBeGreaterThan(before.revision);

    await expect(saveLine(
      runtime,
      countId,
      itemId,
      { shelf: 5, storage: null, revision: before.revision },
      keeper.actor,
    )).rejects.toMatchObject({ code: "line_changed" });
  });
});

describe("Receipt routes through buildApp", () => {
  it("401s a signed-out receipt and 403s Purchasing", async () => {
    const buyer = await purchasing();
    const supplierId = await fixture.supplier();
    const request = await incomingRequest(supplierId, [{ itemId: await item("Route Role Rice", supplierId), requested: 10 }]);
    const url = `/api/stocktake/requests/${request.requestId}/receive`;
    const payload = { lines: [{ line_id: request.lineIds[0], received: 1 }] };

    const signedOut = await app.inject({ method: "POST", url, payload });
    expect(signedOut.statusCode).toBe(401);
    const refused = await app.inject({
      method: "POST",
      url,
      headers: { cookie: cookie(buyer.userId, "purchasing") },
      payload,
    });
    expect(refused.statusCode).toBe(403);
  });

  it("receives over HTTP and returns the persisted request", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const request = await incomingRequest(supplierId, [{ itemId: await item("Route Rice", supplierId), requested: 10 }]);
    const response = await app.inject({
      method: "POST",
      url: `/api/stocktake/requests/${request.requestId}/receive`,
      headers: { cookie: cookie(keeper.userId, "storekeeper") },
      payload: { lines: [{ line_id: request.lineIds[0], received: 7 }] },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.status).toBe("received");
    expect(body.lines[0]).toMatchObject({ received: 7, short: 3, finished: true });
    expect(body.lines[0].received_by).toMatchObject({ user_id: keeper.userId });
  });

  it("returns the documented errors over HTTP", async () => {
    const keeper = await storekeeper();
    const supplierId = await fixture.supplier();
    const request = await incomingRequest(supplierId, [{ itemId: await item("Route Error Rice", supplierId), requested: 10 }]);
    const headers = { cookie: cookie(keeper.userId, "storekeeper") };
    const url = `/api/stocktake/requests/${request.requestId}/receive`;

    const negative = await app.inject({ method: "POST", url, headers, payload: { lines: [{ line_id: request.lineIds[0], received: -1 }] } });
    expect(negative.statusCode).toBe(400);
    expect(negative.json()).toMatchObject({ code: "invalid_input" });

    const empty = await app.inject({ method: "POST", url, headers, payload: { lines: [] } });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toMatchObject({ code: "invalid_input" });

    const unknown = await app.inject({
      method: "POST",
      url: "/api/stocktake/requests/999999/receive",
      headers,
      payload: { lines: [{ line_id: request.lineIds[0], received: 1 }] },
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ code: "not_found" });

    const saved = await app.inject({ method: "POST", url, headers, payload: { lines: [{ line_id: request.lineIds[0], received: 1 }] } });
    expect(saved.statusCode).toBe(200);
    const repeated = await app.inject({ method: "POST", url, headers, payload: { lines: [{ line_id: request.lineIds[0], received: 1 }] } });
    expect(repeated.statusCode).toBe(409);
    expect(repeated.json()).toMatchObject({ code: "line_finished", line_ids: [request.lineIds[0]] });
  });
});
