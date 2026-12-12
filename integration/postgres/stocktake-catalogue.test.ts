import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildApp } from "../../src/build-app.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../src/auth/session.ts";
import { createConnection } from "../../src/db/connection.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import {
  createCategory,
  createItem,
  createSupplier,
  listCatalogue,
  setHighTo,
  updateCategory,
  updateItem,
  updateSupplier,
} from "../../src/features/stocktake/catalogue.ts";
import { StocktakeAccessError } from "../../src/features/stocktake/errors.ts";
import { stocktakeDate } from "../../src/features/stocktake/schedule.ts";
import type {
  CategoryInput,
  ItemInput,
  StocktakeActor,
  SupplierInput,
} from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-catalogue-fixture-only";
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

async function admin(): Promise<{ userId: number; actor: StocktakeActor }> {
  const userId = await fixture.user("admin");
  return { userId, actor: { userId, role: "admin", via: "web" } };
}

function supplierInput(overrides: Partial<SupplierInput> = {}): SupplierInput {
  return {
    name: "Supplier One",
    email: null,
    phone: null,
    website_url: null,
    order_days: [1, 4],
    cover_day: null,
    cover_pct: 0,
    active: true,
    ...overrides,
  };
}

function itemInput(categoryId: number, overrides: Partial<ItemInput> = {}): ItemInput {
  return {
    name: "Test Item",
    category_id: categoryId,
    count_unit: "each",
    par: 10,
    supplier_id: null,
    purchase_price: null,
    supplier_reference: null,
    notes: null,
    count_frequency: "weekly",
    high_to_pct: 15,
    active: true,
    ...overrides,
  };
}

async function eventCount(): Promise<number> {
  return Number((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_events")).rows[0].count);
}

async function followUpSince(itemId: number): Promise<string | null> {
  const row = (await owner.query(
    "SELECT follow_up_since::text AS value FROM staycrew.stocktake_items WHERE id = $1", [itemId],
  )).rows[0];
  return row.value as string | null;
}

describe("Catalogue operations: access", () => {
  it("refuses non-Admin actors directly", async () => {
    const storekeeper: StocktakeActor = { userId: await fixture.user("storekeeper"), role: "storekeeper", via: "web" };
    const cleaner: StocktakeActor = { userId: await fixture.user("cleaner"), role: "cleaner", via: "web" };
    const category: CategoryInput = { name: "Consumables" };
    for (const actor of [storekeeper, cleaner]) {
      await expect(listCatalogue(runtime, actor)).rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(createCategory(runtime, category, actor)).rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(createItem(runtime, itemInput(1), actor)).rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(createSupplier(runtime, supplierInput(), actor)).rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(setHighTo(runtime, { on: true }, actor)).rejects.toBeInstanceOf(StocktakeAccessError);
    }
  });
});

describe("Catalogue operations: create, edit and missing-data totals", () => {
  it("creates categories, suppliers and items and reports missing active data", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Consumables" }, actor);
    const supplier = await createSupplier(runtime, supplierInput({
      name: "Capital Linen", order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 10,
      email: "orders@example.test", phone: "0000 0000", website_url: "https://example.test",
    }), actor);

    expect(category).toEqual({ id: expect.any(Number), name: "Consumables" });
    expect(supplier).toMatchObject({
      code: "CAPITAL-LINEN", name: "Capital Linen", order_days: [1, 2, 3, 4, 5, 6, 7],
      cover_day: 4, cover_pct: 10, active: true, email: "orders@example.test",
    });

    const item = await createItem(runtime, itemInput(category.id, {
      name: "Bath Towel", par: null, supplier_id: null, purchase_price: null,
      count_frequency: "twice_weekly", high_to_pct: 0,
    }), actor);
    expect(item).toMatchObject({
      name: "Bath Towel", category_id: category.id, par: null, supplier_id: null,
      purchase_price: null, count_frequency: "twice_weekly", high_to_pct: 0, active: true,
      image_id: null,
    });

    let catalogue = await listCatalogue(runtime, actor);
    expect(catalogue.categories).toContainEqual(category);
    expect(catalogue.suppliers).toContainEqual(supplier);
    expect(catalogue.items).toContainEqual(item);
    expect(catalogue.missing).toEqual({ par: 1, supplier: 1, price: 1 });
    expect(catalogue.high_to).toEqual({ on: false, since: null });

    const updated = await updateItem(runtime, item.id, itemInput(category.id, {
      name: "Bath Towel", par: 145, supplier_id: supplier.id, purchase_price: 12.5,
      supplier_reference: "BT-145", notes: "Linen cupboard", count_frequency: "daily", high_to_pct: 15,
    }), actor);
    expect(updated).toMatchObject({
      par: 145, supplier_id: supplier.id, purchase_price: 12.5,
      supplier_reference: "BT-145", notes: "Linen cupboard", count_frequency: "daily", high_to_pct: 15,
    });

    catalogue = await listCatalogue(runtime, actor);
    expect(catalogue.missing).toEqual({ par: 0, supplier: 0, price: 0 });
  });

  it("keeps inactive items and suppliers readable and editable", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Cleaning" }, actor);
    const supplier = await createSupplier(runtime, supplierInput({ name: "Clean Co" }), actor);
    const item = await createItem(runtime, itemInput(category.id, { name: "Oven Cleaner", supplier_id: supplier.id }), actor);

    const inactiveItem = await updateItem(runtime, item.id, itemInput(category.id, {
      name: "Oven Cleaner", supplier_id: supplier.id, active: false,
    }), actor);
    expect(inactiveItem.active).toBe(false);

    const inactiveSupplier = await updateSupplier(runtime, supplier.id, supplierInput({
      name: "Clean Co", order_days: [1, 4], active: false,
    }), actor);
    expect(inactiveSupplier.active).toBe(false);

    const catalogue = await listCatalogue(runtime, actor);
    expect(catalogue.items.find((value) => value.id === item.id)?.active).toBe(false);
    expect(catalogue.suppliers.find((value) => value.id === supplier.id)?.active).toBe(false);
    expect(catalogue.missing).toEqual({ par: 0, supplier: 0, price: 0 });
  });

  it("renames a category without changing its id", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Linen" }, actor);
    const renamed = await updateCategory(runtime, category.id, { name: "Linen and towels" }, actor);
    expect(renamed).toEqual({ id: category.id, name: "Linen and towels" });
  });
});

describe("Catalogue operations: duplicate names, codes and order days", () => {
  it("refuses duplicate category, supplier and active item names", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Consumables" }, actor);
    await expect(createCategory(runtime, { name: "Consumables" }, actor)).rejects.toMatchObject({ code: "name_taken" });

    await createSupplier(runtime, supplierInput({ name: "Supplier One" }), actor);
    await expect(createSupplier(runtime, supplierInput({ name: "  supplier one  " }), actor))
      .rejects.toMatchObject({ code: "name_taken" });

    await createItem(runtime, itemInput(category.id, { name: "Bath Towel" }), actor);
    await expect(createItem(runtime, itemInput(category.id, { name: "  bath towel  " }), actor))
      .rejects.toMatchObject({ code: "name_taken" });
    const inactive = await createItem(runtime, itemInput(category.id, { name: "Bath Towel", active: false }), actor);
    expect(inactive.active).toBe(false);
  });

  it("refuses two supplier names that produce the same code", async () => {
    const { actor } = await admin();
    await createSupplier(runtime, supplierInput({ name: "A & B" }), actor);
    await expect(createSupplier(runtime, supplierInput({ name: "A-B" }), actor))
      .rejects.toMatchObject({ code: "name_taken" });
  });

  it("refuses an empty order-day set at the route boundary", async () => {
    const { userId } = await admin();
    const response = await app.inject({
      method: "POST",
      url: "/api/stocktake/suppliers",
      headers: { cookie: cookie(userId, "admin") },
      payload: supplierInput({ order_days: [] }),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "invalid_input" });
  });

  it("keeps a supplier's generated code when the name changes", async () => {
    const { actor } = await admin();
    const supplier = await createSupplier(runtime, supplierInput({ name: "Original Name" }), actor);
    const renamed = await updateSupplier(runtime, supplier.id, supplierInput({ name: "Renamed Supplier" }), actor);
    expect(renamed.code).toBe(supplier.code);
    expect(renamed.name).toBe("Renamed Supplier");
  });
});

describe("Catalogue operations: High TO", () => {
  it("reads off without a settings row, switches on with an activation time and off again", async () => {
    const { userId, actor } = await admin();
    expect((await listCatalogue(runtime, actor)).high_to).toEqual({ on: false, since: null });
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_settings")).rows[0].count).toBe(0);

    const on = await setHighTo(runtime, { on: true }, actor);
    expect(on.on).toBe(true);
    expect(on.since).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const row = (await owner.query(
      "SELECT high_to_on, high_to_since, updated_by, updated_at FROM staycrew.stocktake_settings WHERE id = 1",
    )).rows[0];
    expect(row.high_to_on).toBe(true);
    expect(row.high_to_since).toBe(on.since);
    expect(Number(row.updated_by)).toBe(userId);
    expect(row.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const eventsAfterOn = await eventCount();
    const repeated = await setHighTo(runtime, { on: true }, actor);
    expect(repeated).toEqual(on);
    expect(await eventCount()).toBe(eventsAfterOn);

    const off = await setHighTo(runtime, { on: false }, actor);
    expect(off).toEqual({ on: false, since: null });
    const offRow = (await owner.query(
      "SELECT high_to_on, high_to_since, updated_at FROM staycrew.stocktake_settings WHERE id = 1",
    )).rows[0];
    expect(offRow.high_to_on).toBe(false);
    expect(offRow.high_to_since).toBeNull();
    expect(offRow.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const eventsAfterOff = await eventCount();
    expect(await setHighTo(runtime, { on: false }, actor)).toEqual(off);
    expect(await eventCount()).toBe(eventsAfterOff);
    expect(eventsAfterOff).toBe(2);
  });

  it("stores per-item percentages without changing saved PAR", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Consumables" }, actor);
    const item = await createItem(runtime, itemInput(category.id, { name: "Biscuits", par: 16, high_to_pct: 15 }), actor);
    const zero = await updateItem(runtime, item.id, itemInput(category.id, {
      name: "Biscuits", par: 16, high_to_pct: 0,
    }), actor);
    expect(zero.high_to_pct).toBe(0);
    expect(zero.par).toBe(16);
    await setHighTo(runtime, { on: true }, actor);
    const stored = (await owner.query(
      "SELECT par, high_to_pct FROM staycrew.stocktake_items WHERE id = $1", [item.id],
    )).rows[0];
    expect(stored).toEqual({ par: 16, high_to_pct: 0 });
  });
});

describe("Catalogue operations: open counts and history", () => {
  it("removes a deactivated item from the open count but keeps submitted history", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Consumables" }, actor);
    const item = await createItem(runtime, itemInput(category.id, { name: "Paper Towel" }), actor);
    const openCount = await fixture.count({ status: "open" });
    await fixture.countLine(openCount, item.id);
    const submittedCount = await fixture.count();
    await fixture.countLine(submittedCount, item.id, { par: 10, high_to_pct: 15, cover_pct: 0, effective_par: 12 });

    await updateItem(runtime, item.id, itemInput(category.id, { name: "Paper Towel", active: false }), actor);

    const openLines = await owner.query(
      "SELECT item_id FROM staycrew.stocktake_count_lines WHERE count_id = $1", [openCount],
    );
    expect(openLines.rows).toHaveLength(0);
    const submittedLines = await owner.query(
      "SELECT par, effective_par FROM staycrew.stocktake_count_lines WHERE count_id = $1", [submittedCount],
    );
    expect(submittedLines.rows).toHaveLength(1);
    expect(submittedLines.rows[0]).toEqual({ par: 10, effective_par: 12 });
  });

  it("never rewrites existing request or submitted-count snapshots", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Consumables" }, actor);
    const supplier = await createSupplier(runtime, supplierInput({ name: "Supplier One" }), actor);
    const item = await createItem(runtime, itemInput(category.id, {
      name: "Original Name", par: 10, supplier_id: supplier.id, purchase_price: 2.5,
    }), actor);
    const count = await fixture.count();
    await fixture.countLine(count, item.id, { par: 10, high_to_pct: 15, cover_pct: 0, effective_par: 12 });
    const request = await fixture.request({ supplier_id: supplier.id, count_id: count });
    const line = await fixture.requestLine(request, item.id, {
      source_count_id: count, name: "Original Name", price: 2.5, par: 10, effective_par: 12,
    });

    await updateItem(runtime, item.id, itemInput(category.id, {
      name: "Renamed Item", par: 99, supplier_id: supplier.id, purchase_price: 9.75,
    }), actor);

    const requestLine = (await owner.query(
      "SELECT name, price, par, effective_par FROM staycrew.stocktake_request_lines WHERE id = $1", [line],
    )).rows[0];
    expect(requestLine).toEqual({ name: "Original Name", price: 2.5, par: 10, effective_par: 12 });
    const countLine = (await owner.query(
      "SELECT par, effective_par FROM staycrew.stocktake_count_lines WHERE count_id = $1 AND item_id = $2",
      [count, item.id],
    )).rows[0];
    expect(countLine).toEqual({ par: 10, effective_par: 12 });
  });
});

describe("Catalogue operations: effective supplier follow-up", () => {
  it("marks a pending item for follow-up when its supplier changes and keeps the old line", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Consumables" }, actor);
    const first = await createSupplier(runtime, supplierInput({ name: "First Supplier" }), actor);
    const second = await createSupplier(runtime, supplierInput({ name: "Second Supplier" }), actor);
    const item = await createItem(runtime, itemInput(category.id, { name: "Handwash", supplier_id: first.id }), actor);
    const request = await fixture.request({ supplier_id: first.id });
    await fixture.requestLine(request, item.id);

    await updateItem(runtime, item.id, itemInput(category.id, { name: "Handwash", supplier_id: second.id }), actor);

    expect(await followUpSince(item.id)).toBe(stocktakeDate());
    const pending = await owner.query(
      "SELECT request_id FROM staycrew.stocktake_request_lines WHERE item_id = $1", [item.id],
    );
    expect(pending.rows).toHaveLength(1);
    expect(Number(pending.rows[0].request_id)).toBe(request);
    const secondRequests = await owner.query(
      "SELECT count(*) AS count FROM staycrew.stocktake_requests WHERE supplier_id = $1", [second.id],
    );
    expect(secondRequests.rows[0].count).toBe(0);
  });

  it("marks pending items on supplier deactivation and reactivation", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Consumables" }, actor);
    const supplier = await createSupplier(runtime, supplierInput({ name: "Supplier One" }), actor);
    const item = await createItem(runtime, itemInput(category.id, { name: "Handwash", supplier_id: supplier.id }), actor);
    const request = await fixture.request({ supplier_id: supplier.id });
    await fixture.requestLine(request, item.id);

    await updateSupplier(runtime, supplier.id, supplierInput({ name: "Supplier One", active: false }), actor);
    expect(await followUpSince(item.id)).toBe(stocktakeDate());

    await owner.query("UPDATE staycrew.stocktake_items SET follow_up_since = NULL WHERE id = $1", [item.id]);
    await updateSupplier(runtime, supplier.id, supplierInput({ name: "Supplier One", active: true }), actor);
    expect(await followUpSince(item.id)).toBe(stocktakeDate());
  });

  it("leaves an item without a pending line unmarked", async () => {
    const { actor } = await admin();
    const category = await createCategory(runtime, { name: "Consumables" }, actor);
    const supplier = await createSupplier(runtime, supplierInput({ name: "Supplier One" }), actor);
    const item = await createItem(runtime, itemInput(category.id, { name: "Handwash", supplier_id: supplier.id }), actor);
    await updateSupplier(runtime, supplier.id, supplierInput({ name: "Supplier One", active: false }), actor);
    expect(await followUpSince(item.id)).toBeNull();
  });
});

describe("Catalogue operations: permanent events", () => {
  it("records old and new values once per change and nothing for a no-op", async () => {
    const { userId, actor } = await admin();
    const category = await createCategory(runtime, { name: "Consumables" }, actor);
    const supplier = await createSupplier(runtime, supplierInput({ name: "Supplier One" }), actor);
    const item = await createItem(runtime, itemInput(category.id, { name: "Biscuits", par: 16 }), actor);

    const events = (await owner.query(
      "SELECT actor_id, via, action, entity_type, entity_id, detail FROM staycrew.stocktake_events ORDER BY id",
    )).rows;
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      via: "web", action: "create-category", entity_type: "category",
      detail: { old: null, new: { id: category.id, name: "Consumables" } },
    });
    expect(events[1]).toMatchObject({
      action: "create-supplier", entity_type: "supplier", entity_id: supplier.id,
    });
    expect(events[2]).toMatchObject({
      action: "create-item", entity_type: "item", entity_id: item.id,
      detail: { old: null, new: { name: "Biscuits", par: 16 } },
    });
    for (const event of events) expect(Number(event.actor_id)).toBe(userId);

    const before = await eventCount();
    await updateItem(runtime, item.id, itemInput(category.id, { name: "Biscuits", par: 16 }), actor);
    expect(await eventCount()).toBe(before);

    await updateItem(runtime, item.id, itemInput(category.id, { name: "Biscuits", par: 18 }), actor);
    const update = (await owner.query(
      "SELECT action, detail FROM staycrew.stocktake_events ORDER BY id DESC LIMIT 1",
    )).rows[0];
    expect(update.action).toBe("update-item");
    expect(update.detail).toEqual({ old: { par: 16 }, new: { par: 18 } });
  });
});

describe("Catalogue routes through buildApp", () => {
  it("requires an Admin session before the database adapter check", async () => {
    const adminUser = await fixture.user("admin");
    const storekeeper = await fixture.user("storekeeper");
    const cleaner = await fixture.user("cleaner");

    const signedOut = await app.inject({ method: "GET", url: "/api/stocktake/catalogue" });
    expect(signedOut.statusCode).toBe(401);

    for (const userId of [storekeeper, cleaner]) {
      const response = await app.inject({
        method: "GET", url: "/api/stocktake/catalogue", headers: { cookie: cookie(userId, "storekeeper") },
      });
      expect(response.statusCode).toBe(403);
    }

    const allowed = await app.inject({
      method: "GET", url: "/api/stocktake/catalogue", headers: { cookie: cookie(adminUser, "admin") },
    });
    expect(allowed.statusCode).toBe(200);
    expect(Object.keys(allowed.json()).sort()).toEqual(["categories", "high_to", "items", "missing", "suppliers"]);
  });

  it("creates and edits every Catalogue record with the documented statuses", async () => {
    const userId = await fixture.user("admin");
    const headers = { cookie: cookie(userId, "admin") };

    const categoryResponse = await app.inject({
      method: "POST", url: "/api/stocktake/categories", headers, payload: { name: "Consumables" },
    });
    expect(categoryResponse.statusCode).toBe(201);
    const category = categoryResponse.json();
    expect(category).toEqual({ id: expect.any(Number), name: "Consumables" });

    const duplicate = await app.inject({
      method: "POST", url: "/api/stocktake/categories", headers, payload: { name: "Consumables" },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ code: "name_taken" });

    const supplierResponse = await app.inject({
      method: "POST", url: "/api/stocktake/suppliers", headers,
      payload: supplierInput({ name: "Capital Linen", order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 10 }),
    });
    expect(supplierResponse.statusCode).toBe(201);
    const supplier = supplierResponse.json();

    const itemResponse = await app.inject({
      method: "POST", url: "/api/stocktake/items", headers,
      payload: itemInput(category.id, { name: "Bath Towel", par: 145, supplier_id: supplier.id, purchase_price: 12.5 }),
    });
    expect(itemResponse.statusCode).toBe(201);
    const item = itemResponse.json();
    expect(item).toMatchObject({ name: "Bath Towel", par: 145, supplier_id: supplier.id, purchase_price: 12.5 });

    const invalid = await app.inject({
      method: "POST", url: "/api/stocktake/items", headers,
      payload: { ...itemInput(category.id), name: "", par: 100_000 },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ code: "invalid_input" });
    expect(invalid.json().fields.length).toBeGreaterThanOrEqual(2);

    const unknownCategory = await app.inject({
      method: "POST", url: "/api/stocktake/items", headers,
      payload: itemInput(999_999, { name: "Unknown category" }),
    });
    expect(unknownCategory.statusCode).toBe(404);
    expect(unknownCategory.json()).toMatchObject({ code: "not_found" });

    const updateItemResponse = await app.inject({
      method: "PUT", url: `/api/stocktake/items/${item.id}`, headers,
      payload: itemInput(category.id, { name: "Bath Towel", par: 160, supplier_id: supplier.id, purchase_price: 13 }),
    });
    expect(updateItemResponse.statusCode).toBe(200);
    expect(updateItemResponse.json()).toMatchObject({ par: 160, purchase_price: 13 });

    const updateSupplierResponse = await app.inject({
      method: "PUT", url: `/api/stocktake/suppliers/${supplier.id}`, headers,
      payload: supplierInput({ name: "Capital Linen", order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 12 }),
    });
    expect(updateSupplierResponse.statusCode).toBe(200);
    expect(updateSupplierResponse.json()).toMatchObject({ cover_pct: 12 });

    const updateCategoryResponse = await app.inject({
      method: "PUT", url: `/api/stocktake/categories/${category.id}`, headers, payload: { name: "Cleaning" },
    });
    expect(updateCategoryResponse.statusCode).toBe(200);
    expect(updateCategoryResponse.json()).toEqual({ id: category.id, name: "Cleaning" });

    const missing = await app.inject({
      method: "PUT", url: "/api/stocktake/items/999999", headers, payload: itemInput(category.id),
    });
    expect(missing.statusCode).toBe(404);
  });

  it("refuses a purchase price outside numeric(12,2) on create and update", async () => {
    const userId = await fixture.user("admin");
    const headers = { cookie: cookie(userId, "admin") };
    const category = (await app.inject({
      method: "POST", url: "/api/stocktake/categories", headers, payload: { name: "Consumables" },
    })).json();

    const eventsBefore = await eventCount();
    const tooLarge = await app.inject({
      method: "POST", url: "/api/stocktake/items", headers,
      payload: itemInput(category.id, { name: "Oversized Price", purchase_price: 1e15 }),
    });
    expect(tooLarge.statusCode).toBe(400);
    expect(tooLarge.json()).toMatchObject({ code: "invalid_input" });
    expect(tooLarge.json().fields).toContainEqual(
      expect.objectContaining({ field: "purchase_price" }),
    );
    expect((await owner.query(
      "SELECT count(*) AS count FROM staycrew.stocktake_items WHERE name = 'Oversized Price'",
    )).rows[0].count).toBe(0);
    expect(await eventCount()).toBe(eventsBefore);

    const maximum = await app.inject({
      method: "POST", url: "/api/stocktake/items", headers,
      payload: itemInput(category.id, { name: "Maximum Price", purchase_price: 9_999_999_999.99 }),
    });
    expect(maximum.statusCode).toBe(201);
    const item = maximum.json();
    expect(item.purchase_price).toBe(9_999_999_999.99);

    const updateTooLarge = await app.inject({
      method: "PUT", url: `/api/stocktake/items/${item.id}`, headers,
      payload: itemInput(category.id, { name: "Maximum Price", purchase_price: 1e15 }),
    });
    expect(updateTooLarge.statusCode).toBe(400);
    expect(updateTooLarge.json()).toMatchObject({ code: "invalid_input" });
    expect(updateTooLarge.json().fields).toContainEqual(
      expect.objectContaining({ field: "purchase_price" }),
    );
    expect((await owner.query(
      "SELECT purchase_price FROM staycrew.stocktake_items WHERE id = $1", [item.id],
    )).rows[0].purchase_price).toBe(9_999_999_999.99);

    const valid = await app.inject({
      method: "PUT", url: `/api/stocktake/items/${item.id}`, headers,
      payload: itemInput(category.id, { name: "Maximum Price", purchase_price: 12.5 }),
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toMatchObject({ purchase_price: 12.5 });

    const cleared = await app.inject({
      method: "PUT", url: `/api/stocktake/items/${item.id}`, headers,
      payload: itemInput(category.id, { name: "Maximum Price", purchase_price: null }),
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toMatchObject({ purchase_price: null });
  });

  it("returns exactly { on, since } from the High TO route", async () => {
    const userId = await fixture.user("admin");
    const headers = { cookie: cookie(userId, "admin") };
    const on = await app.inject({ method: "PUT", url: "/api/stocktake/settings/high-to", headers, payload: { on: true } });
    expect(on.statusCode).toBe(200);
    expect(Object.keys(on.json()).sort()).toEqual(["on", "since"]);
    expect(on.json().on).toBe(true);
    expect(on.json().since).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const invalid = await app.inject({
      method: "PUT", url: "/api/stocktake/settings/high-to", headers, payload: { on: "yes" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ code: "invalid_input" });
  });

  it("refuses a non-Admin before parsing a malformed body", async () => {
    const storekeeper = await fixture.user("storekeeper");
    const response = await app.inject({
      method: "POST",
      url: "/api/stocktake/items",
      headers: { cookie: cookie(storekeeper, "storekeeper"), "content-type": "application/json" },
      payload: "{not json",
    });
    expect(response.statusCode).toBe(403);
  });

  it("returns stocktake_unavailable through buildApp on SQLite", async () => {
    const sqlite = createConnection(":memory:");
    const inserted = sqlite.prepare(
      "INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')",
    ).run("sqlite-admin", "fixture-only");
    const sqliteApp = buildApp({ db: sqlite });
    try {
      const response = await sqliteApp.inject({
        method: "GET",
        url: "/api/stocktake/catalogue",
        headers: { cookie: cookie(Number(inserted.lastInsertRowid), "admin") },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: "Stocktake needs PostgreSQL, which is not available.",
        code: "stocktake_unavailable",
      });
    } finally {
      await sqliteApp.close();
      sqlite.close();
    }
  });
});
