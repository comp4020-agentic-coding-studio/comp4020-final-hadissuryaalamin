import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import { buildRequestsForCount } from "../../src/features/stocktake/requests.ts";
import { nextOrderDay } from "../../src/features/stocktake/schedule.ts";
import { withStocktakeTransaction } from "../../src/features/stocktake/transaction.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

beforeAll(async () => {
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1")]);
});

beforeEach(async () => {
  await fixture.reset();
});

afterAll(async () => {
  await fixture.reset();
  await Promise.all([owner.close(), runtime.close()]);
});

// 2030-01-01 is a Tuesday, so these are the weekdays the rules name.
const MONDAY = "2030-01-07";
const TUESDAY = "2030-01-08";
const THURSDAY = "2030-01-10";
const FRIDAY = "2030-01-11";

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const MON_THU = [1, 4];

type BuildResult = Awaited<ReturnType<typeof buildRequestsForCount>>;

async function build(countId: number): Promise<BuildResult> {
  return withStocktakeTransaction(runtime, (client) => buildRequestsForCount(client, countId));
}

async function openCount(date: string): Promise<number> {
  return fixture.count({ count_date: date, kind: "regular", status: "open" });
}

async function submittedCount(date: string): Promise<number> {
  return fixture.count({ count_date: date, kind: "regular", status: "submitted" });
}

type LineValues = {
  shelf?: number;
  storage?: number;
  par?: number | null;
  high_to_pct?: number;
  cover_pct?: number;
  effective_par?: number | null;
  incoming?: number;
  shortage?: number | null;
};

async function countLine(countId: number, itemId: number, values: LineValues = {}): Promise<void> {
  await fixture.countLine(countId, itemId, {
    shelf: values.shelf ?? 0,
    storage: values.storage ?? 0,
    confirmed: true,
    par: values.par === undefined ? 10 : values.par,
    high_to_pct: values.high_to_pct ?? 0,
    cover_pct: values.cover_pct ?? 0,
    effective_par: values.effective_par === undefined ? 10 : values.effective_par,
    incoming: values.incoming ?? 0,
    shortage: values.shortage === undefined ? 10 : values.shortage,
  });
}

type PendingLineValues = {
  requested?: number;
  name?: string;
  count_unit?: string;
  source_count_id?: number;
  shelf?: number;
  storage?: number;
  incoming?: number;
  par?: number;
  high_to_pct?: number;
  cover_pct?: number;
  effective_par?: number;
};

async function pendingRequest(
  supplierId: number | null,
  lines: { itemId: number; values?: PendingLineValues }[],
): Promise<number> {
  const requestId = await fixture.request({ supplier_id: supplierId, status: "pending" });
  for (const line of lines) {
    const values = line.values ?? {};
    await fixture.requestLine(requestId, line.itemId, {
      requested: values.requested ?? 5,
      source_count_id: values.source_count_id ?? await submittedCount(MONDAY),
      shelf: values.shelf ?? 0,
      storage: values.storage ?? 0,
      incoming: values.incoming ?? 0,
      par: values.par ?? 10,
      high_to_pct: values.high_to_pct ?? 0,
      cover_pct: values.cover_pct ?? 0,
      effective_par: values.effective_par ?? 10,
      ...(values.name === undefined ? {} : { name: values.name }),
      ...(values.count_unit === undefined ? {} : { count_unit: values.count_unit }),
    });
  }
  return requestId;
}

async function requestRow(requestId: number): Promise<{
  id: number;
  po_number: string | null;
  supplier_id: number | null;
  status: string;
  replaced_by: number | null;
}> {
  return (await owner.query<{ id: number; po_number: string | null; supplier_id: number | null; status: string; replaced_by: number | null }>(
    `SELECT id, po_number, supplier_id, status, replaced_by
     FROM staycrew.stocktake_requests WHERE id = $1`,
    [requestId],
  )).rows[0];
}

async function pendingRequests(): Promise<{ id: number; supplier_id: number | null; po_number: string | null }[]> {
  return (await owner.query<{ id: number; supplier_id: number | null; po_number: string | null }>(
    `SELECT id, supplier_id, po_number FROM staycrew.stocktake_requests
     WHERE status = $1 ORDER BY id`,
    ["pending"],
  )).rows;
}

async function pendingLines(requestId: number): Promise<{
  item_id: number;
  requested: number;
  source_count_id: number;
  shelf: number;
  storage: number;
  incoming: number;
  par: number;
  high_to_pct: number;
  cover_pct: number;
  effective_par: number;
}[]> {
  return (await owner.query<{ item_id: number; requested: number; source_count_id: number; shelf: number; storage: number; incoming: number; par: number; high_to_pct: number; cover_pct: number; effective_par: number }>(
    `SELECT item_id, requested, source_count_id, shelf, storage, incoming, par,
            high_to_pct, cover_pct, effective_par
     FROM staycrew.stocktake_request_lines WHERE request_id = $1 ORDER BY item_id`,
    [requestId],
  )).rows;
}

async function itemsOnTwoPendingRequests(): Promise<number> {
  const row = (await owner.query(
    `SELECT count(*) AS count FROM (
       SELECT rl.item_id
       FROM staycrew.stocktake_request_lines rl
       JOIN staycrew.stocktake_requests r ON r.id = rl.request_id
       WHERE r.status = $1
       GROUP BY rl.item_id
       HAVING count(*) > 1
     ) duplicates`,
    ["pending"],
  )).rows[0];
  return Number(row.count);
}

describe("Pending-request rebuilding", () => {
  it("replaces a Capital Linen pending quantity with the new count shortage (AC-09)", async () => {
    const supplierId = await fixture.supplier({ name: "Capital Linen", order_days: EVERY_DAY });
    const itemId = await fixture.item({ name: "Bath Towel", supplier_id: supplierId, par: 145 });
    const priorCount = await submittedCount(MONDAY);
    const oldRequest = await pendingRequest(supplierId, [{
      itemId,
      values: { requested: 25, source_count_id: priorCount, shelf: 120, par: 145, effective_par: 145 },
    }]);
    const old = await requestRow(oldRequest);

    const countId = await openCount(TUESDAY);
    await countLine(countId, itemId, {
      shelf: 115, par: 145, effective_par: 145, shortage: 30,
    });

    const result = await build(countId);

    expect(result.requests).toHaveLength(1);
    const created = result.requests[0];
    expect(created.supplier_id).toBe(supplierId);
    expect(created.supplier_name).toBe("Capital Linen");
    expect(created.po_number).toMatch(/^PO-\d{4,}$/);
    expect(created.lines).toEqual([{ item_id: itemId, name: "Bath Towel", count_unit: "each", requested: 30 }]);

    const replaced = await requestRow(oldRequest);
    expect(replaced.status).toBe("replaced");
    expect(replaced.replaced_by).toBe(created.request_id);
    expect(replaced.po_number).toBe(old.po_number);

    const pending = await pendingRequests();
    expect(pending).toHaveLength(1);
    expect(pending[0].id).toBe(created.request_id);
    expect(pending[0].supplier_id).toBe(supplierId);

    const lines = await pendingLines(created.request_id);
    expect(lines).toHaveLength(1);
    expect(Number(lines[0].requested)).toBe(30);
    expect(Number(lines[0].source_count_id)).toBe(countId);
  });

  it("carries an untouched line with its original source count and calculation", async () => {
    const supplierId = await fixture.supplier({ name: "Cleaning Co", order_days: MON_THU });
    const ovenCleaner = await fixture.item({ name: "Oven Cleaner", supplier_id: supplierId, par: 20 });
    const soap = await fixture.item({ name: "Soap", supplier_id: supplierId, par: 10 });
    const priorCount = await submittedCount(MONDAY);
    const oldRequest = await pendingRequest(supplierId, [{
      itemId: ovenCleaner,
      values: {
        name: "Oven Cleaner", requested: 7, source_count_id: priorCount, shelf: 3, storage: 10,
        incoming: 0, par: 20, high_to_pct: 15, cover_pct: 0, effective_par: 23,
      },
    }]);

    const countId = await openCount(THURSDAY);
    await countLine(countId, soap, { shelf: 7, par: 10, effective_par: 10, shortage: 3 });

    const result = await build(countId);

    expect(result.requests).toHaveLength(1);
    const created = result.requests[0];
    expect(created.lines).toHaveLength(2);
    const carried = created.lines.find((line) => line.item_id === ovenCleaner);
    expect(carried).toEqual({ item_id: ovenCleaner, name: "Oven Cleaner", count_unit: "each", requested: 7 });

    const lines = await pendingLines(created.request_id);
    const carriedRow = lines.find((line) => Number(line.item_id) === ovenCleaner);
    expect(carriedRow).toBeDefined();
    expect(Number(carriedRow?.requested)).toBe(7);
    expect(Number(carriedRow?.source_count_id)).toBe(priorCount);
    expect(Number(carriedRow?.shelf)).toBe(3);
    expect(Number(carriedRow?.storage)).toBe(10);
    expect(Number(carriedRow?.par)).toBe(20);
    expect(Number(carriedRow?.high_to_pct)).toBe(15);
    expect(Number(carriedRow?.effective_par)).toBe(23);

    const replaced = await requestRow(oldRequest);
    expect(replaced.status).toBe("replaced");
    expect(replaced.replaced_by).toBe(created.request_id);
  });

  it("moves a reassigned item to its new supplier and leaves no item on two pending requests", async () => {
    const oldSupplier = await fixture.supplier({ name: "Old Supplier", order_days: [1] });
    const newSupplier = await fixture.supplier({ name: "New Supplier", order_days: MON_THU });
    const itemId = await fixture.item({ name: "Reassigned Item", supplier_id: oldSupplier, par: 10 });
    const oldRequest = await pendingRequest(oldSupplier, [{ itemId, values: { requested: 5 } }]);

    await owner.query("UPDATE staycrew.stocktake_items SET supplier_id = $2 WHERE id = $1", [itemId, newSupplier]);

    const countId = await openCount(THURSDAY);
    await countLine(countId, itemId, { shelf: 6, par: 10, effective_par: 10, shortage: 4 });

    const result = await build(countId);

    expect(result.requests).toHaveLength(1);
    const created = result.requests[0];
    expect(created.supplier_id).toBe(newSupplier);
    expect(created.lines).toEqual([{ item_id: itemId, name: "Reassigned Item", count_unit: "each", requested: 4 }]);

    const old = await requestRow(oldRequest);
    expect(old.status).toBe("replaced");
    expect(old.replaced_by).toBeNull();

    const pending = await pendingRequests();
    expect(pending).toHaveLength(1);
    expect(pending[0].supplier_id).toBe(newSupplier);
    expect(await itemsOnTwoPendingRequests()).toBe(0);
  });

  it("keeps an off-day pending line unchanged and reports the next order day", async () => {
    const supplierId = await fixture.supplier({ name: "Monday Only", order_days: [1] });
    const itemId = await fixture.item({ name: "Pillow", supplier_id: supplierId, par: 10 });
    const oldRequest = await pendingRequest(supplierId, [{ itemId, values: { requested: 5 } }]);

    const countId = await openCount(TUESDAY);
    await countLine(countId, itemId, { shelf: 6, par: 10, effective_par: 10, shortage: 4 });

    const result = await build(countId);

    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([{
      item_id: itemId, name: "Pillow", count_unit: "each", shortage: 4,
      supplier_name: "Monday Only", next_order_day: "2030-01-14",
    }]);

    const unchanged = await requestRow(oldRequest);
    expect(unchanged.status).toBe("pending");
    expect(unchanged.replaced_by).toBeNull();
    const lines = await pendingLines(oldRequest);
    expect(lines).toHaveLength(1);
    expect(Number(lines[0].requested)).toBe(5);
  });

  it("keeps a line marked for follow-up after the count date", async () => {
    const supplierId = await fixture.supplier({ name: "Daily Co", order_days: EVERY_DAY });
    const itemId = await fixture.item({ name: "Late Item", supplier_id: supplierId, par: 10 });
    const oldRequest = await pendingRequest(supplierId, [{ itemId, values: { requested: 5 } }]);
    await owner.query("UPDATE staycrew.stocktake_items SET follow_up_since = $2 WHERE id = $1", [itemId, "2030-01-09"]);

    const countId = await openCount(TUESDAY);
    await countLine(countId, itemId, { shelf: 6, par: 10, effective_par: 10, shortage: 4 });

    const result = await build(countId);

    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([{
      item_id: itemId, name: "Late Item", count_unit: "each", shortage: 4,
      supplier_name: "Daily Co", next_order_day: "2030-01-09",
    }]);
    const unchanged = await requestRow(oldRequest);
    expect(unchanged.status).toBe("pending");
    expect(Number((await pendingLines(oldRequest))[0].requested)).toBe(5);
  });

  it("moves a No supplier holding line to a real supplier after assignment", async () => {
    const supplierId = await fixture.supplier({ name: "Capital Linen", order_days: MON_THU });
    const itemId = await fixture.item({ name: "Hand Towel", supplier_id: null, par: 10 });
    const holding = await pendingRequest(null, [{ itemId, values: { requested: 5 } }]);

    await owner.query("UPDATE staycrew.stocktake_items SET supplier_id = $2 WHERE id = $1", [itemId, supplierId]);

    const countId = await openCount(THURSDAY);
    await countLine(countId, itemId, { shelf: 4, par: 10, effective_par: 10, shortage: 6 });

    const result = await build(countId);

    expect(result.requests).toHaveLength(1);
    const created = result.requests[0];
    expect(created.supplier_id).toBe(supplierId);
    expect(created.po_number).toMatch(/^PO-\d{4,}$/);
    expect(created.lines).toEqual([{ item_id: itemId, name: "Hand Towel", count_unit: "each", requested: 6 }]);

    const old = await requestRow(holding);
    expect(old.status).toBe("replaced");
    expect(old.replaced_by).toBeNull();
    expect(await pendingRequests()).toHaveLength(1);
    expect(await itemsOnTwoPendingRequests()).toBe(0);
  });

  it("creates no request for a No supplier shortage on a non-order day", async () => {
    const itemId = await fixture.item({ name: "Unassigned", supplier_id: null, par: 10 });
    const countId = await openCount(TUESDAY);
    await countLine(countId, itemId, { shelf: 4, par: 10, effective_par: 10, shortage: 6 });

    const result = await build(countId);

    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([{
      item_id: itemId, name: "Unassigned", count_unit: "each", shortage: 6,
      supplier_name: null, next_order_day: THURSDAY,
    }]);
    expect(await pendingRequests()).toEqual([]);
  });

  it("removes a pending line when the new count shows no shortage", async () => {
    const supplierId = await fixture.supplier({ name: "Daily Co", order_days: EVERY_DAY });
    const itemId = await fixture.item({ name: "Soap", supplier_id: supplierId, par: 10 });
    const oldRequest = await pendingRequest(supplierId, [{ itemId, values: { requested: 5 } }]);

    const countId = await openCount(TUESDAY);
    await countLine(countId, itemId, { shelf: 12, par: 10, effective_par: 10, shortage: 0 });

    const result = await build(countId);

    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([]);
    const old = await requestRow(oldRequest);
    expect(old.status).toBe("replaced");
    expect(old.replaced_by).toBeNull();
    expect(await pendingRequests()).toEqual([]);
  });

  it("leaves a pending request alone when the count changes none of its lines", async () => {
    const supplierId = await fixture.supplier({ name: "Daily Co", order_days: EVERY_DAY });
    const pendingItem = await fixture.item({ name: "Pending Item", supplier_id: supplierId, par: 10 });
    const otherItem = await fixture.item({ name: "Other Item", supplier_id: supplierId, par: 10 });
    const oldRequest = await pendingRequest(supplierId, [{ itemId: pendingItem, values: { requested: 5 } }]);

    const countId = await openCount(TUESDAY);
    await countLine(countId, otherItem, { shelf: 12, par: 10, effective_par: 10, shortage: 0 });

    const result = await build(countId);

    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([]);
    const unchanged = await requestRow(oldRequest);
    expect(unchanged.status).toBe("pending");
    expect(unchanged.replaced_by).toBeNull();
    expect(await pendingRequests()).toHaveLength(1);
    expect(Number((await pendingLines(oldRequest))[0].requested)).toBe(5);
  });

  it("allocates the next PO number and keeps the replaced request number", async () => {
    const supplierId = await fixture.supplier({ name: "Capital Linen", order_days: EVERY_DAY });
    const itemId = await fixture.item({ name: "Bath Towel", supplier_id: supplierId, par: 10 });
    const oldRequest = await pendingRequest(supplierId, [{ itemId, values: { requested: 5 } }]);
    const old = await requestRow(oldRequest);
    expect(old.po_number).toBe("PO-0001");

    const countId = await openCount(TUESDAY);
    await countLine(countId, itemId, { shelf: 4, par: 10, effective_par: 10, shortage: 6 });

    const result = await build(countId);

    expect(result.requests[0].po_number).toBe("PO-0002");
    const replaced = await requestRow(oldRequest);
    expect(replaced.po_number).toBe("PO-0001");
    expect(replaced.status).toBe("replaced");
    expect(replaced.replaced_by).toBe(result.requests[0].request_id);
  });

  it("creates no request when the count has no shortages", async () => {
    const supplierId = await fixture.supplier({ name: "Daily Co", order_days: EVERY_DAY });
    const itemId = await fixture.item({ name: "Plenty", supplier_id: supplierId, par: 10 });
    const countId = await openCount(TUESDAY);
    await countLine(countId, itemId, { shelf: 20, par: 10, effective_par: 10, shortage: 0 });

    const result = await build(countId);

    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([]);
    expect(await pendingRequests()).toEqual([]);
  });

  it("treats an inactive supplier as No supplier", async () => {
    const supplierId = await fixture.supplier({ name: "Closed Co", order_days: [1], active: false });
    const itemId = await fixture.item({ name: "Orphan", supplier_id: supplierId, par: 10 });
    const oldRequest = await pendingRequest(supplierId, [{ itemId, values: { requested: 5 } }]);

    const countId = await openCount(THURSDAY);
    await countLine(countId, itemId, { shelf: 4, par: 10, effective_par: 10, shortage: 6 });

    const result = await build(countId);

    expect(result.requests).toHaveLength(1);
    expect(result.requests[0].supplier_id).toBeNull();
    expect(result.requests[0].po_number).toBeNull();
    expect(result.requests[0].lines).toEqual([
      { item_id: itemId, name: "Orphan", count_unit: "each", requested: 6 },
    ]);
    const old = await requestRow(oldRequest);
    expect(old.status).toBe("replaced");
    expect(old.replaced_by).toBeNull();
  });

  it("creates no line for an item without a PAR", async () => {
    const supplierId = await fixture.supplier({ name: "Daily Co", order_days: EVERY_DAY });
    const itemId = await fixture.item({ name: "No Par", supplier_id: supplierId, par: null });
    const countId = await openCount(TUESDAY);
    await countLine(countId, itemId, { shelf: 0, par: null, effective_par: null, shortage: null });

    const result = await build(countId);

    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([]);
    expect(await pendingRequests()).toEqual([]);
  });

  it("keeps a carried line on its original supplier when the item is not ordered today", async () => {
    const oldSupplier = await fixture.supplier({ name: "Old Supplier", order_days: EVERY_DAY });
    const newSupplier = await fixture.supplier({ name: "New Supplier", order_days: [1] });
    const itemId = await fixture.item({ name: "Moved Item", supplier_id: oldSupplier, par: 10 });
    const oldRequest = await pendingRequest(oldSupplier, [{ itemId, values: { requested: 5 } }]);
    await owner.query("UPDATE staycrew.stocktake_items SET supplier_id = $2 WHERE id = $1", [itemId, newSupplier]);

    const countId = await openCount(TUESDAY);
    await countLine(countId, itemId, { shelf: 6, par: 10, effective_par: 10, shortage: 4 });

    const result = await build(countId);

    expect(result.requests).toEqual([]);
    expect(result.waiting).toEqual([{
      item_id: itemId, name: "Moved Item", count_unit: "each", shortage: 4,
      supplier_name: "New Supplier", next_order_day: "2030-01-14",
    }]);
    const unchanged = await requestRow(oldRequest);
    expect(unchanged.status).toBe("pending");
    expect(unchanged.supplier_id).toBe(oldSupplier);
    expect(Number((await pendingLines(oldRequest))[0].requested)).toBe(5);
  });
});
