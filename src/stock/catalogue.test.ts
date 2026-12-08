import { describe, expect, it } from "vitest";
import { createConnection } from "../db/connection.ts";
import { createItem, listItems, StockValidationError, updateItem } from "./catalogue.ts";

async function seed() {
  const db = createConnection(":memory:");
  await createItem(db, { name: "Toilet paper", category: "Consumables", par: 40 });
  await createItem(db, { name: "Bath towel", category: "Capital Linen", par: 100, par_unit: "bundles" });
  await createItem(db, { name: "Glass cleaner", category: "Cleaning", unit: "1 retail container" });
  return db;
}

describe("listItems", () => {
  it("returns every active item with its full shape", async () => {
    const db = await seed();
    const items = await listItems(db);
    expect(items.map((i) => i.name)).toEqual(["Bath towel", "Glass cleaner", "Toilet paper"]);
    expect(items.find((i) => i.name === "Bath towel")).toEqual({
      id: expect.any(Number), name: "Bath towel", category: "Capital Linen", unit: null,
      par: 100, par_unit: "bundles", supplier: null, stocktake_type: "capital_linen", active: true,
    });
  });

  it("filters by stocktake type", async () => {
    const db = await seed();
    expect((await listItems(db, { type: "capital_linen" })).map((i) => i.name)).toEqual(["Bath towel"]);
    expect((await listItems(db, { type: "stock" })).map((i) => i.name)).toEqual(["Glass cleaner", "Toilet paper"]);
  });

  it("filters by category", async () => {
    const db = await seed();
    expect((await listItems(db, { category: "Cleaning" })).map((i) => i.name)).toEqual(["Glass cleaner"]);
  });

  it("hides retired items unless asked", async () => {
    const db = await seed();
    const [towel] = await listItems(db, { type: "capital_linen" });
    await updateItem(db, towel!.id, { active: false });
    expect(await listItems(db, { type: "capital_linen" })).toEqual([]);
    expect((await listItems(db, { type: "capital_linen", includeInactive: true }))[0]).toMatchObject({ active: false });
  });
});

describe("createItem", () => {
  it("leaves par and unit null rather than inventing a default", async () => {
    const item = await createItem(createConnection(":memory:"), { name: "Ink cartridge", category: "Onboarding" });
    expect(item).toMatchObject({ par: null, unit: null, par_unit: null, supplier: null, active: true, stocktake_type: "stock" });
  });

  it("trims the name and derives capital_linen from the category", async () => {
    const item = await createItem(createConnection(":memory:"), { name: "  Sheet set ", category: "Capital Linen" });
    expect(item).toMatchObject({ name: "Sheet set", stocktake_type: "capital_linen" });
  });

  it.each([
    ["a blank name", { name: "   ", category: "Cleaning" }],
    ["a missing name", { category: "Cleaning" }],
    ["a blank category", { name: "Mop", category: " " }],
    ["a negative par", { name: "Mop", category: "Cleaning", par: -1 }],
    ["a fractional par", { name: "Mop", category: "Cleaning", par: 2.5 }],
    ["a par above the ceiling", { name: "Mop", category: "Cleaning", par: 1_000_001 }],
    ["a huge par", { name: "Mop", category: "Cleaning", par: 1e12 }],
    ["a par that is not a number", { name: "Mop", category: "Cleaning", par: "lots" }],
    ["a par_unit on a non-linen item", { name: "Mop", category: "Cleaning", par: 3, par_unit: "bundles" }],
  ])("rejects %s", async (_label, input) => {
    const db = createConnection(":memory:");
    await expect(createItem(db, input as never)).rejects.toBeInstanceOf(StockValidationError);
    expect(await listItems(db)).toEqual([]);
  });
});

describe("updateItem", () => {
  it("preserves disjoint edits to the same item when they overlap", async () => {
    const db = await seed();
    try {
      const [paper] = await listItems(db, { category: "Consumables" });
      await Promise.all([
        updateItem(db, paper!.id, { supplier: "Local" }),
        updateItem(db, paper!.id, { par: 45 }),
      ]);
      expect((await listItems(db, { category: "Consumables" }))[0]).toMatchObject({ supplier: "Local", par: 45 });
    } finally { db.close(); }
  });

  it("changes only the fields given", async () => {
    const db = await seed();
    const [glass] = await listItems(db, { category: "Cleaning" });
    const updated = await updateItem(db, glass!.id, { supplier: "Bunnings" });
    expect(updated).toMatchObject({ name: "Glass cleaner", unit: "1 retail container", supplier: "Bunnings" });
  });

  it("can clear a par back to null", async () => {
    const db = await seed();
    const [paper] = await listItems(db, { category: "Consumables" });
    expect(paper!.par).toBe(40);
    expect((await updateItem(db, paper!.id, { par: null }))!.par).toBeNull();
  });

  it("follows a category change into the stocktake type, and drops a stale par_unit", async () => {
    const db = await seed();
    const [towel] = await listItems(db, { type: "capital_linen" });
    const moved = await updateItem(db, towel!.id, { category: "Non-capital linen", par_unit: null });
    expect(moved).toMatchObject({ stocktake_type: "stock", par_unit: null });
  });

  it("rejects a blank name or negative par and leaves the row alone", async () => {
    const db = await seed();
    const [paper] = await listItems(db, { category: "Consumables" });
    await expect(updateItem(db, paper!.id, { name: "" })).rejects.toBeInstanceOf(StockValidationError);
    await expect(updateItem(db, paper!.id, { par: -5 })).rejects.toBeInstanceOf(StockValidationError);
    expect((await listItems(db, { category: "Consumables" }))[0]).toMatchObject({ name: "Toilet paper", par: 40 });
  });

  it.each([["fractional", 2.5], ["above the ceiling", 1_000_001], ["huge", 1e12]])("rejects a %s par", async (_l, par) => {
    const db = await seed();
    const [paper] = await listItems(db, { category: "Consumables" });
    await expect(updateItem(db, paper!.id, { par })).rejects.toBeInstanceOf(StockValidationError);
    expect((await listItems(db, { category: "Consumables" }))[0]!.par).toBe(40);
  });

  it("accepts the ceiling and keeps a linen par of 100 bundles", async () => {
    const db = await seed();
    const [paper] = await listItems(db, { category: "Consumables" });
    expect((await updateItem(db, paper!.id, { par: 1_000_000 }))!.par).toBe(1_000_000);
    expect(await listItems(db, { type: "capital_linen" })).toEqual([expect.objectContaining({ par: 100, par_unit: "bundles" })]);
  });

  it("returns undefined for an item that does not exist", async () => {
    expect(await updateItem(createConnection(":memory:"), 999, { name: "x" })).toBeUndefined();
  });
});
