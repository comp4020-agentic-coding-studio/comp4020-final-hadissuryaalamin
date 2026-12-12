import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildApp } from "../../src/build-app.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../src/auth/session.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import { updateItem } from "../../src/features/stocktake/catalogue.ts";
import {
  addLine,
  confirmLine,
  discardCount,
  getCount,
  listToday,
  saveLine,
  startCount,
} from "../../src/features/stocktake/counts.ts";
import { StocktakeAccessError, StocktakeError } from "../../src/features/stocktake/errors.ts";
import {
  addDays,
  isOrderDay,
  nextOrderDay,
  stocktakeDate,
} from "../../src/features/stocktake/schedule.ts";
import type {
  Count,
  CountLine,
  ItemInput,
  StocktakeActor,
} from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-counts-fixture-only";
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

async function storekeeper(): Promise<{ userId: number; actor: StocktakeActor }> {
  const userId = await fixture.user("storekeeper");
  return { userId, actor: actor(userId) };
}

async function eventCount(): Promise<number> {
  return Number((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_events")).rows[0].count);
}

async function countRows(): Promise<number> {
  return Number((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_counts")).rows[0].count);
}

function lineByName(count: Count, name: string): CountLine {
  const line = count.lines.find((value) => value.name === name);
  if (!line) throw new Error(`count ${count.id} has no line named ${name}`);
  return line;
}

/** A synthetic submitted count on `date` that holds one confirmed line. */
async function submittedLine(
  date: string,
  itemId: number,
  values: { shelf?: number; storage?: number; submitted_at?: string; startedBy?: number } = {},
): Promise<number> {
  const startedBy = values.startedBy ?? await fixture.user("storekeeper");
  const countId = await fixture.count({
    count_date: date,
    status: "submitted",
    started_by: startedBy,
    submitted_by: startedBy,
    submitted_at: values.submitted_at ?? new Date().toISOString(),
  });
  await fixture.countLine(countId, itemId, {
    shelf: values.shelf ?? 0,
    storage: values.storage ?? 0,
    confirmed: true,
    counted_by: startedBy,
    counted_at: values.submitted_at ?? new Date().toISOString(),
  });
  return countId;
}

function itemInput(categoryId: number, overrides: Partial<ItemInput> = {}): ItemInput {
  return {
    name: "Revision Item",
    category_id: categoryId,
    count_unit: "each",
    par: 5,
    supplier_id: null,
    purchase_price: null,
    supplier_reference: null,
    notes: null,
    count_frequency: "daily",
    high_to_pct: 15,
    active: true,
    ...overrides,
  };
}

const TODAY = (): string => stocktakeDate();

describe("Count operations: access", () => {
  it("refuses non-Storekeeper actors and lets all three Stocktake roles read a count", async () => {
    const countId = await fixture.count({ status: "submitted" });
    const admin: StocktakeActor = { userId: await fixture.user("admin"), role: "admin", via: "web" };
    const purchasing: StocktakeActor = { userId: await fixture.user("purchasing"), role: "purchasing", via: "web" };
    const cleaner: StocktakeActor = { userId: await fixture.user("cleaner"), role: "cleaner", via: "web" };
    const store: StocktakeActor = { userId: await fixture.user("storekeeper"), role: "storekeeper", via: "web" };

    for (const denied of [admin, purchasing, cleaner]) {
      await expect(listToday(runtime, denied)).rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(startCount(runtime, denied)).rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(saveLine(runtime, 1, 1, { shelf: 1, storage: 1, revision: 1 }, denied))
        .rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(confirmLine(runtime, 1, 1, { revision: 1 }, denied))
        .rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(addLine(runtime, 1, { item_id: 1 }, denied))
        .rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(discardCount(runtime, 1, denied)).rejects.toBeInstanceOf(StocktakeAccessError);
    }
    await expect(getCount(runtime, countId, cleaner)).rejects.toBeInstanceOf(StocktakeAccessError);
    for (const allowed of [admin, purchasing, store]) {
      await expect(getCount(runtime, countId, allowed)).resolves.toMatchObject({ id: countId });
    }
  });
});

describe("Today summary", () => {
  it("reports the date, due items, order day, High TO, undelivered orders and addable items", async () => {
    const date = TODAY();
    const { userId, actor: store } = await storekeeper();
    const categoryId = await fixture.category({ name: "Today Category" });
    const supplierId = await fixture.supplier({
      name: "Capital Linen",
      order_days: [1, 2, 3, 4, 5, 6, 7],
      cover_day: null,
      cover_pct: 0,
      active: true,
    });
    const dueItem = await fixture.item({
      name: "Due Daily", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 16, high_to_pct: 15, count_unit: "box",
    });
    const countedToday = await fixture.item({
      name: "Counted Today", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 4,
    });
    await submittedLine(addDays(date, -1), dueItem, {
      startedBy: userId, shelf: 5, storage: 10,
      submitted_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const correction = await fixture.count({
      count_date: date, kind: "correction", status: "submitted",
      started_by: userId, submitted_by: userId, submitted_at: new Date().toISOString(),
    });
    await fixture.countLine(correction, countedToday, {
      shelf: 1, storage: 2, confirmed: true, counted_by: userId, counted_at: new Date().toISOString(),
    });
    await fixture.settings({ high_to_on: true, high_to_since: new Date().toISOString() });
    const requestId = await fixture.request({ supplier_id: supplierId, status: "incoming" });

    const summary = await listToday(runtime, store);
    expect(summary.date).toBe(date);
    expect(summary.is_order_day).toBe(isOrderDay(null, date));
    expect(summary.next_order_day).toBe(nextOrderDay(null, date));
    expect(summary.due_count).toBe(1);
    expect(summary.next_kind).toBe("regular");
    expect(summary.open_count).toBeNull();
    expect(summary.high_to).toEqual({ on: true, since: expect.any(String) });
    expect(summary.undelivered).toEqual([{
      request_id: requestId,
      po_number: expect.stringMatching(/^PO-/),
      supplier_name: "Capital Linen",
    }]);
    expect(summary.addable_items.map((item) => item.name).sort())
      .toEqual(["Counted Today", "Due Daily"]);
    expect(summary.addable_items.find((item) => item.item_id === dueItem)).toMatchObject({
      name: "Due Daily", category: "Today Category", count_unit: "box", image_id: null,
    });
  });
});

describe("Start and resume", () => {
  it("returns one shared open count for concurrent starts and writes one event", async () => {
    const { userId, actor: store } = await storekeeper();
    const categoryId = await fixture.category();
    await fixture.item({ name: "Concurrent Item", category_id: categoryId, count_frequency: "daily", par: 5 });

    const [first, second] = await Promise.all([
      startCount(runtime, store),
      startCount(runtime, store),
    ]);
    expect(first.count.id).toBe(second.count.id);
    expect([first.created, second.created].sort()).toEqual([false, true]);
    expect(first.count).toMatchObject({
      count_date: TODAY(), kind: "regular", status: "open", high_to_on: false,
      submitted_by: null, submitted_at: null,
    });
    expect(first.count.started_by).toEqual({ user_id: userId, username: expect.any(String) });
    expect(first.count.lines).toHaveLength(1);
    expect(first.count.lines[0]).toMatchObject({
      name: "Concurrent Item", due_reason: "scheduled", shelf: null, storage: null,
      confirmed: false, from_last_count: false, counted_by: null, counted_at: null,
    });
    expect(await countRows()).toBe(1);
    expect(await eventCount()).toBe(1);

    const resumed = await startCount(runtime, store);
    expect(resumed.created).toBe(false);
    expect(resumed.count.id).toBe(first.count.id);
    expect(await eventCount()).toBe(1);
  });

  it("resumes an unfinished count from an earlier date and keeps that date", async () => {
    const { userId, actor: store } = await storekeeper();
    const categoryId = await fixture.category();
    const itemId = await fixture.item({ name: "Unfinished Item", category_id: categoryId, count_frequency: "daily" });
    const yesterday = addDays(TODAY(), -1);
    const openId = await fixture.count({
      count_date: yesterday, status: "open", kind: "regular", started_by: userId,
    });
    await fixture.countLine(openId, itemId, { shelf: 4, storage: 6 });

    const resumed = await startCount(runtime, store);
    expect(resumed.created).toBe(false);
    expect(resumed.count.id).toBe(openId);
    expect(resumed.count.count_date).toBe(yesterday);
    expect(resumed.count.lines).toEqual([
      expect.objectContaining({ item_id: itemId, shelf: 4, storage: 6, confirmed: false }),
    ]);
    expect(await countRows()).toBe(1);
    expect(await eventCount()).toBe(0);
  });

  it("fixes the regular due list at start and starts a correction empty", async () => {
    const { userId, actor: store } = await storekeeper();
    const date = TODAY();
    const categoryId = await fixture.category();
    const supplierId = await fixture.supplier({ order_days: [1, 4] });
    const dueItem = await fixture.item({
      name: "Due At Start", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 5,
    });
    const weeklyItem = await fixture.item({
      name: "Already Counted", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "weekly", par: 3,
    });
    const correction = await fixture.count({
      count_date: date, kind: "correction", status: "submitted",
      started_by: userId, submitted_by: userId, submitted_at: new Date().toISOString(),
    });
    await fixture.countLine(correction, weeklyItem, {
      shelf: 3, storage: 0, confirmed: true, counted_by: userId, counted_at: new Date().toISOString(),
    });

    const started = await startCount(runtime, store);
    expect(started.created).toBe(true);
    expect(started.count.kind).toBe("regular");
    expect(started.count.lines.map((line) => line.item_id)).toEqual([dueItem]);

    const laterItem = await fixture.item({
      name: "Became Due Later", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 2,
    });
    const reread = await getCount(runtime, started.count.id, store);
    expect(reread.lines.map((line) => line.item_id)).toEqual([dueItem]);
    const today = await listToday(runtime, store);
    expect(today.due_count).toBe(2);
    expect(today.open_count?.id).toBe(started.count.id);
    expect(today.addable_items.map((item) => item.item_id).sort())
      .toEqual([weeklyItem, laterItem].sort((a, b) => a - b));
  });

  it("starts a correction only after a submitted regular count on that date", async () => {
    const { userId, actor: store } = await storekeeper();
    const date = TODAY();
    const categoryId = await fixture.category();
    const itemId = await fixture.item({ name: "Correction Item", category_id: categoryId, count_frequency: "daily" });
    await fixture.count({
      count_date: date, kind: "regular", status: "submitted",
      started_by: userId, submitted_by: userId, submitted_at: new Date().toISOString(),
    });

    const started = await startCount(runtime, store);
    expect(started.created).toBe(true);
    expect(started.count).toMatchObject({ kind: "correction", status: "open", count_date: date });
    expect(started.count.lines).toEqual([]);

    const added = await addLine(runtime, started.count.id, { item_id: itemId }, store);
    expect(added.created).toBe(true);
    expect(added.line).toMatchObject({
      item_id: itemId, due_reason: "added", confirmed: false, from_last_count: false,
    });
  });
});

describe("Prefill and confirmation", () => {
  it("prefills the last count and adds later receipts to storage without confirming", async () => {
    const { userId, actor: store } = await storekeeper();
    const date = TODAY();
    const categoryId = await fixture.category();
    const supplierId = await fixture.supplier({ order_days: [1, 4] });
    const itemId = await fixture.item({
      name: "Prefilled Towel", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 20,
    });
    const firstEver = await fixture.item({
      name: "Never Counted", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 8,
    });
    const submittedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const lastCountId = await submittedLine(addDays(date, -1), itemId, {
      startedBy: userId, shelf: 5, storage: 10, submitted_at: submittedAt,
    });
    const requestId = await fixture.request({
      supplier_id: supplierId, status: "received", count_id: lastCountId,
    });
    await fixture.requestLine(requestId, itemId, {
      requested: 8, received: 3, received_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      received_by: userId, source_count_id: lastCountId,
    });

    const started = await startCount(runtime, store);
    expect(started.count.kind).toBe("regular");
    const prefilled = lineByName(started.count, "Prefilled Towel");
    expect(prefilled).toMatchObject({
      item_id: itemId, shelf: 5, storage: 13, confirmed: false,
      from_last_count: true, counted_by: null, counted_at: null, on_hand: 18,
    });
    expect(lineByName(started.count, "Never Counted")).toMatchObject({
      item_id: firstEver, shelf: null, storage: null, confirmed: false,
      from_last_count: false, on_hand: null, preview_order: null,
    });

    const confirmed = await confirmLine(runtime, started.count.id, itemId, {
      revision: prefilled.revision,
    }, store);
    expect(confirmed.line).toMatchObject({
      confirmed: true, shelf: 5, storage: 13,
      counted_by: { user_id: userId, username: expect.any(String) },
      counted_at: expect.any(String),
    });
    expect(confirmed.line.revision).toBeGreaterThan(prefilled.revision);
    expect(confirmed.line.from_last_count).toBe(false);
  });

  it("treats explicit zeros as counted and blanks as not counted", async () => {
    const { actor: store } = await storekeeper();
    const categoryId = await fixture.category();
    const supplierId = await fixture.supplier({ order_days: [1, 4] });
    const itemId = await fixture.item({
      name: "Zero Item", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 4,
    });
    const started = await startCount(runtime, store);
    const line = lineByName(started.count, "Zero Item");

    const zeros = await saveLine(runtime, started.count.id, itemId, {
      shelf: 0, storage: 0, revision: line.revision,
    }, store);
    expect(zeros.line).toMatchObject({
      shelf: 0, storage: 0, confirmed: true, on_hand: 0, preview_order: 4, result: "order",
    });
    expect(zeros.line.revision).toBeGreaterThan(line.revision);

    const blankStorage = await saveLine(runtime, started.count.id, itemId, {
      shelf: 3, storage: null, revision: zeros.line.revision,
    }, store);
    expect(blankStorage.line).toMatchObject({
      shelf: 3, storage: null, confirmed: false, on_hand: null, preview_order: null,
    });

    await expect(confirmLine(runtime, started.count.id, itemId, {
      revision: blankStorage.line.revision,
    }, store)).rejects.toMatchObject({ code: "invalid_input" });

    const bothBlank = await saveLine(runtime, started.count.id, itemId, {
      shelf: null, storage: null, revision: blankStorage.line.revision,
    }, store);
    expect(bothBlank.line).toMatchObject({ shelf: null, storage: null, confirmed: false });
  });
});

describe("Revisions and stale saves", () => {
  it("never reuses a revision after a stale save or a removed and re-added line", async () => {
    const { actor: store } = await storekeeper();
    const categoryId = await fixture.category();
    const itemId = await fixture.item({ name: "Revision Item", category_id: categoryId, count_frequency: "daily", par: 5 });
    const started = await startCount(runtime, store);
    const original = lineByName(started.count, "Revision Item");

    const firstSave = await saveLine(runtime, started.count.id, itemId, {
      shelf: 1, storage: 2, revision: original.revision,
    }, store);
    expect(firstSave.line.revision).toBeGreaterThan(original.revision);

    const stale = await saveLine(runtime, started.count.id, itemId, {
      shelf: 9, storage: 9, revision: original.revision,
    }, store).catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(StocktakeError);
    expect(stale).toMatchObject({
      code: "line_changed",
      details: { line: expect.objectContaining({ shelf: 1, storage: 2, revision: firstSave.line.revision }) },
    });

    // T08 removes a deactivated item's line from the open count. Reactivating
    // it does not bring the line back; a fresh add takes a new sequence value,
    // so the old revision stays stale.
    const adminUser = await fixture.user("admin");
    const admin: StocktakeActor = { userId: adminUser, role: "admin", via: "web" };
    await updateItem(runtime, itemId, itemInput(categoryId, { active: false }), admin);
    expect((await getCount(runtime, started.count.id, store)).lines).toEqual([]);
    await updateItem(runtime, itemId, itemInput(categoryId, { active: true }), admin);

    const readded = await addLine(runtime, started.count.id, { item_id: itemId }, store);
    expect(readded.created).toBe(true);
    expect(readded.line.revision).toBeGreaterThan(firstSave.line.revision);

    await expect(saveLine(runtime, started.count.id, itemId, {
      shelf: 3, storage: 3, revision: firstSave.line.revision,
    }, store)).rejects.toMatchObject({ code: "line_changed" });

    const current = await saveLine(runtime, started.count.id, itemId, {
      shelf: 4, storage: 4, revision: readded.line.revision,
    }, store);
    expect(current.line.revision).toBeGreaterThan(readded.line.revision);
  });
});

describe("Add an item that is not due", () => {
  it("adds it once and refuses unknown or inactive items", async () => {
    const { userId, actor: store } = await storekeeper();
    const date = TODAY();
    const categoryId = await fixture.category();
    const supplierId = await fixture.supplier({ order_days: [1, 4] });
    const dueItem = await fixture.item({
      name: "Due Add Base", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 5,
    });
    const notDue = await fixture.item({
      name: "Not Due", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "weekly", par: 3,
    });
    const correction = await fixture.count({
      count_date: date, kind: "correction", status: "submitted",
      started_by: userId, submitted_by: userId, submitted_at: new Date().toISOString(),
    });
    await fixture.countLine(correction, notDue, {
      shelf: 2, storage: 1, confirmed: true, counted_by: userId, counted_at: new Date().toISOString(),
    });
    const inactive = await fixture.item({
      name: "Inactive Add", category_id: categoryId, count_frequency: "daily", active: false,
    });

    const started = await startCount(runtime, store);
    expect(started.count.lines.map((line) => line.item_id)).toEqual([dueItem]);

    const added = await addLine(runtime, started.count.id, { item_id: notDue }, store);
    expect(added.created).toBe(true);
    expect(added.line).toMatchObject({
      item_id: notDue, due_reason: "added", shelf: 2, storage: 1,
      confirmed: false, from_last_count: true,
    });
    const again = await addLine(runtime, started.count.id, { item_id: notDue }, store);
    expect(again.created).toBe(false);
    expect(again.line.revision).toBe(added.line.revision);

    await expect(addLine(runtime, started.count.id, { item_id: inactive }, store))
      .rejects.toMatchObject({ code: "invalid_input" });
    await expect(addLine(runtime, started.count.id, { item_id: 999_999 }, store))
      .rejects.toMatchObject({ code: "not_found" });
  });
});

describe("Server-side preview", () => {
  it("matches the order calculation on reads and saves", async () => {
    const { actor: store } = await storekeeper();
    const categoryId = await fixture.category();
    const supplierId = await fixture.supplier({ name: "Preview Supplier", order_days: [1, 4], active: true });
    const inactiveSupplier = await fixture.supplier({ name: "Inactive Supplier", order_days: [1], active: true });
    const biscuit = await fixture.item({
      name: "Biscuits", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 16, high_to_pct: 15,
    });
    const noSupplier = await fixture.item({
      name: "Loose Item", category_id: categoryId, supplier_id: null,
      count_frequency: "daily", par: 10,
    });
    const inactiveItem = await fixture.item({
      name: "Inactive Supplier Item", category_id: categoryId, supplier_id: inactiveSupplier,
      count_frequency: "daily", par: 10,
    });
    const noPar = await fixture.item({
      name: "No PAR Item", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: null,
    });
    await owner.query("UPDATE staycrew.stocktake_suppliers SET active = false WHERE id = $1", [inactiveSupplier]);

    const started = await startCount(runtime, store);
    const biscuitLine = lineByName(started.count, "Biscuits");
    const saved = await saveLine(runtime, started.count.id, biscuit, {
      shelf: 5, storage: 10, revision: biscuitLine.revision,
    }, store);
    expect(saved.line).toMatchObject({
      on_hand: 15, incoming: 0, par: 16, high_to_pct: 0, cover_pct: 0,
      effective_par: 16, preview_order: 1, result: "order", no_par: false,
    });

    const savings = await Promise.all([
      saveLine(runtime, started.count.id, noSupplier, {
        shelf: 2, storage: 3, revision: lineByName(started.count, "Loose Item").revision,
      }, store),
      saveLine(runtime, started.count.id, inactiveItem, {
        shelf: 2, storage: 3,
        revision: lineByName(started.count, "Inactive Supplier Item").revision,
      }, store),
      saveLine(runtime, started.count.id, noPar, {
        shelf: 2, storage: 3, revision: lineByName(started.count, "No PAR Item").revision,
      }, store),
    ]);
    expect(savings[0].line).toMatchObject({
      supplier_name: null, preview_order: 5, result: "no_supplier",
    });
    expect(savings[1].line).toMatchObject({
      supplier_name: null, preview_order: 5, result: "no_supplier",
    });
    expect(savings[2].line).toMatchObject({
      no_par: true, effective_par: null, preview_order: 0, result: "ok",
    });

    await fixture.settings({ high_to_on: true, high_to_since: new Date().toISOString() });
    const withHighTo = await getCount(runtime, started.count.id, store);
    expect(lineByName(withHighTo, "Biscuits")).toMatchObject({
      high_to_pct: 15, effective_par: 19, preview_order: 4,
    });

    const requestId = await fixture.request({ supplier_id: supplierId, status: "incoming" });
    await fixture.requestLine(requestId, biscuit, { requested: 5, source_count_id: started.count.id });
    const withIncoming = await getCount(runtime, started.count.id, store);
    expect(lineByName(withIncoming, "Biscuits")).toMatchObject({
      incoming: 5, preview_order: 0, result: "ok",
    });
  });
});

describe("Discard", () => {
  it("discards an open correction, removes its photos and refuses later writes", async () => {
    const { userId, actor: store } = await storekeeper();
    const categoryId = await fixture.category();
    const itemId = await fixture.item({ name: "Correction Fraction", category_id: categoryId, count_frequency: "daily" });
    const countId = await fixture.count({
      count_date: TODAY(), kind: "correction", status: "open", started_by: userId,
    });
    const line = await fixture.countLine(countId, itemId, { shelf: 1, storage: 2 });
    const imageId = await fixture.image({
      kind: "count_area", count_id: countId, area: "right_shelf",
      stored_at: new Date().toISOString(), attached_at: new Date().toISOString(),
    });
    expect((await getCount(runtime, countId, store)).photos).toEqual([
      expect.objectContaining({ image_id: imageId, area: "right_shelf", expired: false }),
    ]);

    const discarded = await discardCount(runtime, countId, store);
    expect(discarded).toMatchObject({ id: countId, status: "discarded", photos: [] });
    expect(discarded.lines.map((value) => value.item_id)).toEqual([itemId]);
    const image = (await owner.query(
      "SELECT deleted_at FROM staycrew.stocktake_images WHERE id = $1", [imageId],
    )).rows[0];
    expect(image.deleted_at).not.toBeNull();
    expect(await eventCount()).toBe(1);

    await expect(saveLine(runtime, countId, itemId, {
      shelf: 9, storage: 9, revision: Number(line.revision),
    }, store)).rejects.toMatchObject({ code: "count_discarded" });
    await expect(confirmLine(runtime, countId, itemId, { revision: Number(line.revision) }, store))
      .rejects.toMatchObject({ code: "count_discarded" });
    await expect(addLine(runtime, countId, { item_id: itemId }, store))
      .rejects.toMatchObject({ code: "count_discarded" });
    await expect(discardCount(runtime, countId, store)).rejects.toMatchObject({ code: "count_discarded" });
    expect(await eventCount()).toBe(1);
  });

  it("refuses a regular count with lines and allows an empty regular count", async () => {
    const { userId, actor: store } = await storekeeper();
    const categoryId = await fixture.category();
    const itemId = await fixture.item({ name: "Regular Line", category_id: categoryId, count_frequency: "daily" });
    const withLines = await fixture.count({
      count_date: TODAY(), kind: "regular", status: "open", started_by: userId,
    });
    await fixture.countLine(withLines, itemId);
    await expect(discardCount(runtime, withLines, store)).rejects.toMatchObject({ code: "cannot_discard" });
    expect((await owner.query("SELECT status FROM staycrew.stocktake_counts WHERE id = $1", [withLines])).rows[0].status)
      .toBe("open");
    expect(await eventCount()).toBe(0);

    await owner.query(
      "DELETE FROM staycrew.stocktake_count_lines WHERE count_id = $1", [withLines],
    );
    await expect(discardCount(runtime, withLines, store)).resolves.toMatchObject({ status: "discarded" });
  });

  it("refuses a submitted count and starts a new regular count after a discarded one", async () => {
    const { userId, actor: store } = await storekeeper();
    const date = TODAY();
    const categoryId = await fixture.category();
    const itemId = await fixture.item({ name: "Fresh Start", category_id: categoryId, count_frequency: "daily", par: 4 });
    const submitted = await fixture.count({
      count_date: date, kind: "regular", status: "submitted",
      started_by: userId, submitted_by: userId, submitted_at: new Date().toISOString(),
    });
    await expect(discardCount(runtime, submitted, store)).rejects.toMatchObject({ code: "count_submitted" });

    await fixture.reset();
    const freshUser = await fixture.user("storekeeper");
    const freshActor = actor(freshUser);
    const freshCategory = await fixture.category();
    const freshItem = await fixture.item({ name: "Fresh Start", category_id: freshCategory, count_frequency: "daily", par: 4 });
    const open = await fixture.count({
      count_date: date, kind: "regular", status: "open", started_by: freshUser,
    });
    await discardCount(runtime, open, freshActor);

    const started = await startCount(runtime, freshActor);
    expect(started.created).toBe(true);
    expect(started.count.kind).toBe("regular");
    expect(started.count.lines.map((line) => line.item_id)).toEqual([freshItem]);
    expect(itemId).toBeGreaterThan(0);
  });
});

describe("Count draft routes through buildApp", () => {
  it("serves the draft flow with the documented statuses and response shapes", async () => {
    const storekeeperUser = await fixture.user("storekeeper");
    const adminUser = await fixture.user("admin");
    const purchasingUser = await fixture.user("purchasing");
    const cleanerUser = await fixture.user("cleaner");
    const categoryId = await fixture.category();
    const supplierId = await fixture.supplier({ order_days: [1, 4] });
    const itemId = await fixture.item({
      name: "Route Biscuits", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "daily", par: 16, high_to_pct: 15,
    });
    const notDue = await fixture.item({
      name: "Route Not Due", category_id: categoryId, supplier_id: supplierId,
      count_frequency: "weekly", par: 3,
    });
    const countedToday = await fixture.count({
      count_date: TODAY(), kind: "correction", status: "submitted",
      started_by: storekeeperUser, submitted_by: storekeeperUser, submitted_at: new Date().toISOString(),
    });
    await fixture.countLine(countedToday, notDue, {
      shelf: 1, storage: 0, confirmed: true,
      counted_by: storekeeperUser, counted_at: new Date().toISOString(),
    });

    const signedOut = await app.inject({ method: "GET", url: "/api/stocktake/today" });
    expect(signedOut.statusCode).toBe(401);
    for (const [userId, role] of [[adminUser, "admin"], [purchasingUser, "purchasing"], [cleanerUser, "cleaner"]] as const) {
      const refused = await app.inject({
        method: "GET", url: "/api/stocktake/today", headers: { cookie: cookie(userId, role) },
      });
      expect(refused.statusCode).toBe(403);
    }

    const headers = { cookie: cookie(storekeeperUser, "storekeeper") };
    const today = await app.inject({ method: "GET", url: "/api/stocktake/today", headers });
    expect(today.statusCode).toBe(200);
    expect(Object.keys(today.json()).sort()).toEqual([
      "addable_items", "date", "due_count", "high_to", "is_order_day",
      "next_kind", "next_order_day", "open_count", "undelivered",
    ]);

    const started = await app.inject({ method: "POST", url: "/api/stocktake/counts", headers });
    expect(started.statusCode).toBe(201);
    const count = started.json() as Count;
    expect(Object.keys(count).sort()).toEqual([
      "count_date", "high_to_on", "id", "kind", "lines", "photos",
      "started_at", "started_by", "status", "submitted_at", "submitted_by",
    ]);
    expect(count).toMatchObject({ count_date: TODAY(), kind: "regular", status: "open" });
    const line = lineByName(count, "Route Biscuits");
    expect(Object.keys(line).sort()).toEqual([
      "category", "confirmed", "count_unit", "counted_at", "counted_by", "cover_pct",
      "due_reason", "effective_par", "from_last_count", "high_to_pct", "image_id",
      "incoming", "item_id", "name", "no_par", "on_hand", "par", "preview_order",
      "result", "revision", "shelf", "storage", "supplier_name",
    ]);

    const resumed = await app.inject({ method: "POST", url: "/api/stocktake/counts", headers });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json()).toMatchObject({ id: count.id });

    const saved = await app.inject({
      method: "PUT", url: `/api/stocktake/counts/${count.id}/lines/${itemId}`,
      headers, payload: { shelf: 5, storage: 10, revision: line.revision },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().line).toMatchObject({
      shelf: 5, storage: 10, confirmed: true, on_hand: 15,
      effective_par: 16, preview_order: 1, result: "order",
    });
    const savedRevision = saved.json().line.revision;

    for (const [userId, role] of [[adminUser, "admin"], [purchasingUser, "purchasing"], [storekeeperUser, "storekeeper"]] as const) {
      const detail = await app.inject({
        method: "GET", url: `/api/stocktake/counts/${count.id}`, headers: { cookie: cookie(userId, role) },
      });
      expect(detail.statusCode).toBe(200);
      expect(detail.json()).toMatchObject({ id: count.id, status: "open" });
    }
    const missing = await app.inject({
      method: "GET", url: "/api/stocktake/counts/999999", headers,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: "not_found" });

    const stale = await app.inject({
      method: "PUT", url: `/api/stocktake/counts/${count.id}/lines/${itemId}`,
      headers, payload: { shelf: 1, storage: 1, revision: line.revision },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({
      code: "line_changed",
      line: expect.objectContaining({ shelf: 5, storage: 10, revision: savedRevision }),
    });

    const confirmed = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${count.id}/lines/${itemId}/confirm`,
      headers, payload: { revision: savedRevision },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().line).toMatchObject({ confirmed: true });

    const added = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${count.id}/lines`,
      headers, payload: { item_id: notDue },
    });
    expect(added.statusCode).toBe(201);
    expect(added.json().line).toMatchObject({ item_id: notDue, due_reason: "added" });
    const addedAgain = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${count.id}/lines`,
      headers, payload: { item_id: notDue },
    });
    expect(addedAgain.statusCode).toBe(200);
    expect(addedAgain.json().line.revision).toBe(added.json().line.revision);

    const invalid = await app.inject({
      method: "PUT", url: `/api/stocktake/counts/${count.id}/lines/${itemId}`,
      headers, payload: { shelf: "five", storage: 10, revision: savedRevision },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ code: "invalid_input" });
    expect(invalid.json().fields.length).toBeGreaterThan(0);

    const cannotDiscard = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${count.id}/discard`, headers,
    });
    expect(cannotDiscard.statusCode).toBe(409);
    expect(cannotDiscard.json()).toMatchObject({ code: "cannot_discard" });
  });

  it("starts one shared count for concurrent HTTP requests", async () => {
    const userId = await fixture.user("storekeeper");
    const categoryId = await fixture.category();
    await fixture.item({ name: "Shared HTTP Item", category_id: categoryId, count_frequency: "daily", par: 5 });
    const headers = { cookie: cookie(userId, "storekeeper") };

    const [first, second] = await Promise.all([
      app.inject({ method: "POST", url: "/api/stocktake/counts", headers }),
      app.inject({ method: "POST", url: "/api/stocktake/counts", headers }),
    ]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 201]);
    expect(first.json().id).toBe(second.json().id);
    expect(await countRows()).toBe(1);
    expect(await eventCount()).toBe(1);
  });

  it("discards an empty regular count over HTTP and refuses later line writes", async () => {
    const userId = await fixture.user("storekeeper");
    const headers = { cookie: cookie(userId, "storekeeper") };
    const started = await app.inject({ method: "POST", url: "/api/stocktake/counts", headers });
    expect(started.statusCode).toBe(201);
    const count = started.json() as Count;
    expect(count.lines).toEqual([]);

    const discarded = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${count.id}/discard`, headers,
    });
    expect(discarded.statusCode).toBe(200);
    expect(discarded.json()).toMatchObject({ status: "discarded", photos: [] });

    const categoryId = await fixture.category();
    const itemId = await fixture.item({
      name: "Late Item", category_id: categoryId, count_frequency: "daily", par: 5,
    });
    const save = await app.inject({
      method: "PUT", url: `/api/stocktake/counts/${count.id}/lines/${itemId}`,
      headers, payload: { shelf: 1, storage: 1, revision: 1 },
    });
    expect(save.statusCode).toBe(409);
    expect(save.json()).toMatchObject({ code: "count_discarded" });
    const confirm = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${count.id}/lines/${itemId}/confirm`,
      headers, payload: { revision: 1 },
    });
    expect(confirm.statusCode).toBe(409);
    expect(confirm.json()).toMatchObject({ code: "count_discarded" });
    const add = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${count.id}/lines`,
      headers, payload: { item_id: itemId },
    });
    expect(add.statusCode).toBe(409);
    expect(add.json()).toMatchObject({ code: "count_discarded" });
    const again = await app.inject({
      method: "POST", url: `/api/stocktake/counts/${count.id}/discard`, headers,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "count_discarded" });
  });
});
