import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildApp } from "../../src/build-app.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../src/auth/session.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import { submitCount } from "../../src/features/stocktake/counts.ts";
import { StocktakeAccessError } from "../../src/features/stocktake/errors.ts";
import { approveRequest, rejectRequest } from "../../src/features/stocktake/requests.ts";
import { stocktakeDate } from "../../src/features/stocktake/schedule.ts";
import { COUNT_AREAS, type RequestDetail, type StocktakeActor } from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

let app: ReturnType<typeof buildApp>;
let sourceDay = 0;

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-decisions-fixture-only";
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

// 2030-01-07 is a Monday, so these are the weekdays the rules name.
const MONDAY = "2030-01-07";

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

async function requestRow(requestId: number): Promise<{
  status: string; decided_by: number | null; decided_at: string | null; reject_reason: string | null;
}> {
  return (await owner.query<{ status: string; decided_by: number | null; decided_at: string | null; reject_reason: string | null }>(
    "SELECT status, decided_by, decided_at, reject_reason FROM staycrew.stocktake_requests WHERE id = $1",
    [requestId],
  )).rows[0];
}

async function itemFollowUp(itemId: number): Promise<string | null> {
  return (await owner.query<{ follow_up_since: string | null }>(
    "SELECT follow_up_since::text AS follow_up_since FROM staycrew.stocktake_items WHERE id = $1",
    [itemId],
  )).rows[0].follow_up_since;
}

async function lineRow(lineId: number): Promise<{ drop_reason: string | null }> {
  return (await owner.query<{ drop_reason: string | null }>(
    "SELECT drop_reason FROM staycrew.stocktake_request_lines WHERE id = $1",
    [lineId],
  )).rows[0];
}

async function item(name: string, supplierId: number | null): Promise<number> {
  return fixture.item({ name, supplier_id: supplierId, par: 10, high_to_pct: 0 });
}

function sourceDate(): string {
  sourceDay += 1;
  return new Date(Date.UTC(2030, 2, sourceDay)).toISOString().slice(0, 10);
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

async function readyCount(itemId: number): Promise<{ countId: number; actor: StocktakeActor }> {
  const userId = await fixture.user("storekeeper");
  const countId = await fixture.count({ count_date: MONDAY, kind: "regular", status: "open", started_by: userId });
  await fixture.countLine(countId, itemId, {
    shelf: 0, storage: 0, confirmed: true, counted_by: userId, counted_at: new Date().toISOString(),
  });
  const now = new Date().toISOString();
  for (const area of COUNT_AREAS) {
    await fixture.image({ count_id: countId, area, stored_at: now, attached_at: now });
  }
  return { countId, actor: actor(userId, "storekeeper") };
}

describe("Approval", () => {
  it("makes a pending request incoming and returns its detail", async () => {
    const { userId, actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier({ order_days: [1, 4] });
    const first = await item("Approval Towel", supplierId);
    const second = await item("Approval Soap", supplierId);
    const { requestId, lineIds } = await pendingRequest(supplierId, [
      { itemId: first }, { itemId: second, requested: 7 },
    ]);

    const detail = await approveRequest(runtime, requestId, {}, purchasingActor);

    expect(detail).toMatchObject({
      id: requestId, status: "incoming", supplier_id: supplierId, read_only: false,
      line_count: 2, partly_received: false, reject_reason: null,
    });
    expect(detail.decided_by).toEqual({ user_id: userId, username: expect.any(String) });
    expect(detail.lines.map((line) => line.requested)).toEqual([5, 7]);
    expect(detail.lines.every((line) => line.finished === false)).toBe(true);
    expect(detail.timeline.at(-1)).toMatchObject({ action: "approve-request", text: "Approved" });
    expect(await requestRow(requestId)).toMatchObject({ status: "incoming", decided_by: userId });
    expect(await eventCount()).toBe(1);
    expect(lineIds).toHaveLength(2);
  });

  it("drops one line with a reason and approves the other two (AC-19)", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier({ order_days: [1, 4] });
    const keptOne = await item("Kept One", supplierId);
    const keptTwo = await item("Kept Two", supplierId);
    const dropped = await item("Dropped Item", supplierId);
    const { requestId, lineIds } = await pendingRequest(supplierId, [
      { itemId: keptOne }, { itemId: keptTwo }, { itemId: dropped },
    ]);

    const detail = await approveRequest(runtime, requestId, {
      drops: [{ line_id: lineIds[2], reason: "Supplier discontinued it" }],
    }, purchasingActor);

    expect(detail.status).toBe("incoming");
    expect(detail.lines.find((line) => line.id === lineIds[2])).toMatchObject({
      drop_reason: "Supplier discontinued it", finished: true,
    });
    expect(detail.lines.filter((line) => line.finished)).toHaveLength(1);
    expect(await lineRow(lineIds[2])).toEqual({ drop_reason: "Supplier discontinued it" });
    expect(await itemFollowUp(dropped)).toBe(stocktakeDate());
    expect(await itemFollowUp(keptOne)).toBeNull();
  });

  it("refuses to approve when every line is dropped", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const only = await item("Only Item", supplierId);
    const { requestId, lineIds } = await pendingRequest(supplierId, [{ itemId: only }]);

    await expect(approveRequest(runtime, requestId, {
      drops: [{ line_id: lineIds[0], reason: "Not needed" }],
    }, purchasingActor)).rejects.toMatchObject({ code: "no_lines_left" });
    expect((await requestRow(requestId)).status).toBe("pending");
    expect(await eventCount()).toBe(0);
  });

  it("refuses a drop without a reason", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Reason One", supplierId);
    const second = await item("Reason Two", supplierId);
    const { requestId, lineIds } = await pendingRequest(supplierId, [{ itemId: first }, { itemId: second }]);

    await expect(approveRequest(runtime, requestId, {
      drops: [{ line_id: lineIds[0], reason: "   " }],
    }, purchasingActor)).rejects.toMatchObject({ code: "invalid_input" });
    expect((await requestRow(requestId)).status).toBe("pending");
  });

  it("refuses a drop of a line that is not on the request", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Foreign One", supplierId);
    const second = await item("Foreign Two", await fixture.supplier());
    const { requestId } = await pendingRequest(supplierId, [{ itemId: first }]);
    const other = await pendingRequest(await fixture.supplier(), [{ itemId: second }]);

    await expect(approveRequest(runtime, requestId, {
      drops: [{ line_id: other.lineIds[0], reason: "Wrong request" }],
    }, purchasingActor)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("refuses the No supplier list", async () => {
    const { actor: purchasingActor } = await purchasing();
    const holding = await item("Holding Item", null);
    const { requestId } = await pendingRequest(null, [{ itemId: holding }]);

    await expect(approveRequest(runtime, requestId, {}, purchasingActor))
      .rejects.toMatchObject({ code: "supplier_required" });
    await expect(rejectRequest(runtime, requestId, { reason: "No supplier" }, purchasingActor))
      .rejects.toMatchObject({ code: "supplier_required" });
    expect((await requestRow(requestId)).status).toBe("pending");
  });

  it("refuses a replaced request and reports the latest one", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Replaced Item", supplierId);
    const old = await pendingRequest(supplierId, [{ itemId: first }]);
    await owner.query("UPDATE staycrew.stocktake_requests SET status = 'replaced' WHERE id = $1", [old.requestId]);
    const latest = await pendingRequest(supplierId, [{ itemId: first }]);
    await owner.query("UPDATE staycrew.stocktake_requests SET replaced_by = $2 WHERE id = $1", [old.requestId, latest.requestId]);

    await expect(approveRequest(runtime, old.requestId, {}, purchasingActor))
      .rejects.toMatchObject({ code: "request_replaced", details: { latest_request_id: latest.requestId } });
  });

  it("reports a null latest request when nothing is pending", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Gone Item", supplierId);
    const old = await pendingRequest(supplierId, [{ itemId: first }]);
    await owner.query("UPDATE staycrew.stocktake_requests SET status = 'replaced' WHERE id = $1", [old.requestId]);

    await expect(approveRequest(runtime, old.requestId, {}, purchasingActor))
      .rejects.toMatchObject({ code: "request_replaced", details: { latest_request_id: null } });
  });

  it("refuses a second approval", async () => {
    const { userId, actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Twice Item", supplierId);
    const { requestId } = await pendingRequest(supplierId, [{ itemId: first }]);

    await approveRequest(runtime, requestId, {}, purchasingActor);
    await expect(approveRequest(runtime, requestId, {}, purchasingActor)).rejects.toMatchObject({
      code: "already_decided",
      details: { status: "incoming", decided_by: { user_id: userId } },
    });
    expect(await eventCount()).toBe(1);
  });

  it("refuses actors other than Purchasing", async () => {
    const supplierId = await fixture.supplier();
    const first = await item("Role Item", supplierId);
    const { requestId } = await pendingRequest(supplierId, [{ itemId: first }]);
    for (const role of ["storekeeper", "admin", "cleaner"] as const) {
      const userId = await fixture.user(role);
      await expect(approveRequest(runtime, requestId, {}, actor(userId, role)))
        .rejects.toBeInstanceOf(StocktakeAccessError);
    }
  });

  it("approves a Capital Linen request like any other (AC-15)", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier({ name: "Capital Linen", order_days: [1, 2, 3, 4, 5, 6, 7] });
    const linen = await item("Bath Towel", supplierId);
    const { requestId } = await pendingRequest(supplierId, [{ itemId: linen, requested: 12 }]);

    const detail = await approveRequest(runtime, requestId, {}, purchasingActor);

    expect(detail).toMatchObject({ status: "incoming", supplier_name: "Capital Linen" });
    expect(detail.lines[0].requested).toBe(12);
  });
});

describe("Rejection", () => {
  it("rejects with a reason and sets follow-up on every item (AC-14)", async () => {
    const { userId, actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Reject One", supplierId);
    const second = await item("Reject Two", supplierId);
    const { requestId } = await pendingRequest(supplierId, [{ itemId: first }, { itemId: second }]);

    const detail = await rejectRequest(runtime, requestId, { reason: "Supplier closed for the week" }, purchasingActor);

    expect(detail).toMatchObject({
      status: "rejected", reject_reason: "Supplier closed for the week",
      decided_by: { user_id: userId },
    });
    expect(detail.timeline.at(-1)).toMatchObject({
      action: "reject-request", text: "Rejected: Supplier closed for the week",
    });
    expect(await itemFollowUp(first)).toBe(stocktakeDate());
    expect(await itemFollowUp(second)).toBe(stocktakeDate());
    expect(await requestRow(requestId)).toMatchObject({
      status: "rejected", reject_reason: "Supplier closed for the week",
    });
  });

  it("refuses a rejection without a reason", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("No Reason Item", supplierId);
    const { requestId } = await pendingRequest(supplierId, [{ itemId: first }]);

    await expect(rejectRequest(runtime, requestId, { reason: "  " }, purchasingActor))
      .rejects.toMatchObject({ code: "invalid_input" });
    expect((await requestRow(requestId)).status).toBe("pending");
  });

  it("refuses a rejection after approval", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Late Reject Item", supplierId);
    const { requestId } = await pendingRequest(supplierId, [{ itemId: first }]);

    await approveRequest(runtime, requestId, {}, purchasingActor);
    await expect(rejectRequest(runtime, requestId, { reason: "Too late" }, purchasingActor))
      .rejects.toMatchObject({ code: "already_decided", details: { status: "incoming" } });
  });
});

describe("Decisions under concurrency", () => {
  it("lets only one of two concurrent approvals become incoming", async () => {
    const { actor: purchasingActor } = await purchasing();
    const supplierId = await fixture.supplier();
    const first = await item("Race One", supplierId);
    const second = await item("Race Two", supplierId);
    const { requestId } = await pendingRequest(supplierId, [{ itemId: first }, { itemId: second }]);

    const results = await Promise.allSettled([
      approveRequest(runtime, requestId, {}, purchasingActor),
      approveRequest(runtime, requestId, {}, purchasingActor),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((result) => result.status === "rejected");
    expect(refused).toMatchObject({ status: "rejected", reason: { code: "already_decided" } });
    expect((await requestRow(requestId)).status).toBe("incoming");
    expect(await eventCount()).toBe(1);
  });

  it("races approval against submission without two current versions", async () => {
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
    const row = await requestRow(requestId);
    const created = submission.value.requests.find((request) => request.supplier_id === supplierId);
    if (approval.status === "fulfilled") {
      expect(row.status).toBe("incoming");
      expect(created).toBeDefined();
    } else {
      expect(approval.reason).toMatchObject({ code: "request_replaced" });
      expect(row.status).toBe("replaced");
      expect((approval.reason as { details: { latest_request_id: number | null } }).details.latest_request_id)
        .toBe(created?.request_id ?? null);
    }
    const pending = (await owner.query(
      "SELECT count(*) AS count FROM staycrew.stocktake_requests WHERE supplier_id = $1 AND status = 'pending'",
      [supplierId],
    )).rows[0];
    expect(Number(pending.count)).toBeLessThanOrEqual(1);
  });
});

describe("Decision routes through buildApp", () => {
  it("approves and rejects over HTTP with the documented shapes", async () => {
    const purchasingUser = await fixture.user("purchasing");
    const storekeeperUser = await fixture.user("storekeeper");
    const supplierId = await fixture.supplier();
    const first = await item("Route Approve", supplierId);
    const second = await item("Route Reject", await fixture.supplier());
    const approveTarget = await pendingRequest(supplierId, [{ itemId: first }]);
    const rejectTarget = await pendingRequest(await fixture.supplier(), [{ itemId: second }]);

    const signedOut = await app.inject({ method: "POST", url: `/api/stocktake/requests/${approveTarget.requestId}/approve` });
    expect(signedOut.statusCode).toBe(401);
    const refused = await app.inject({
      method: "POST", url: `/api/stocktake/requests/${approveTarget.requestId}/approve`,
      headers: { cookie: cookie(storekeeperUser, "storekeeper") }, payload: {},
    });
    expect(refused.statusCode).toBe(403);

    const headers = { cookie: cookie(purchasingUser, "purchasing") };
    const approved = await app.inject({
      method: "POST", url: `/api/stocktake/requests/${approveTarget.requestId}/approve`,
      headers, payload: {},
    });
    expect(approved.statusCode).toBe(200);
    const detail = approved.json() as RequestDetail;
    expect(Object.keys(detail).sort()).toEqual([
      "count_date", "count_id", "created_at", "decided_at", "decided_by", "id",
      "latest_request_id", "line_count", "lines", "partly_received", "po_number",
      "read_only", "reject_reason", "replaced_by", "status", "supplier_id",
      "supplier_name", "timeline",
    ]);
    expect(Object.keys(detail.lines[0]).sort()).toEqual([
      "adjustments", "confirmed", "count_unit", "cover_pct", "drop_reason",
      "effective_par", "expected", "finished", "high_to_pct", "id", "image_id",
      "incoming", "item_id", "name", "par", "price", "received", "received_at",
      "received_by", "requested", "shelf", "short", "source_count_id", "storage",
    ]);
    expect(detail.status).toBe("incoming");

    const rejected = await app.inject({
      method: "POST", url: `/api/stocktake/requests/${rejectTarget.requestId}/reject`,
      headers, payload: { reason: "Not this week" },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json()).toMatchObject({ status: "rejected", reject_reason: "Not this week" });

    const missingReason = await app.inject({
      method: "POST", url: `/api/stocktake/requests/${rejectTarget.requestId}/reject`,
      headers, payload: {},
    });
    expect(missingReason.statusCode).toBe(400);
    expect(missingReason.json()).toMatchObject({ code: "invalid_input" });
  });

  it("returns request_replaced with the latest request over HTTP", async () => {
    const purchasingUser = await fixture.user("purchasing");
    const supplierId = await fixture.supplier();
    const first = await item("Route Replaced", supplierId);
    const old = await pendingRequest(supplierId, [{ itemId: first }]);
    await owner.query("UPDATE staycrew.stocktake_requests SET status = 'replaced' WHERE id = $1", [old.requestId]);
    const latest = await pendingRequest(supplierId, [{ itemId: first }]);

    const response = await app.inject({
      method: "POST", url: `/api/stocktake/requests/${old.requestId}/approve`,
      headers: { cookie: cookie(purchasingUser, "purchasing") }, payload: {},
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "request_replaced", latest_request_id: latest.requestId });
  });
});
