import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import { importStocktakeCatalogue, StocktakeImportError } from "../../scripts/import-stocktake.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

let tempDir: string;

const SUPPLIERS = [
  "code,name,email,phone,website_url",
  "CAP-LINEN,Capital Linen,orders@example.test,0000 0000,https://example.test",
  "SUP-2,Second Supplier,,,",
  "",
].join("\n");

const ITEMS = [
  "item_id,name,category,count_unit,par,supplier,purchase_price,supplier_reference,notes,count_frequency,order_pack_size",
  "IT-1,Bath Towel,Linen,bundle,145,CAP-LINEN,12.50,BT-145,Linen cupboard,twice_weekly,1",
  'IT-2,Biscuits,Consumables,pack,16,,,,"Contains ""quoted"" text",weekly,',
  "IT-3,Handwash,Consumables,bottle,,CAP-LINEN,,,,daily,",
  "IT-4,Floor Cleaner,Consumables,each,5,Second Supplier,0.99,,,monthly,",
  "",
].join("\n");

// The owner-supplied header lines, used exactly as received. Values are
// invented for the synthetic release-style check.
const OWNER_SUPPLIERS = [
  "supplier_id,supplier_name,contact_email,contact_phone,website_url",
  "CAP-LINEN,Capital Linen,orders@example.test,0000 0000,https://example.test",
  "SUP-2,Second Supplier,second@example.test,1111 1111,",
  "",
].join("\n");

const OWNER_ITEMS = [
  "item_id,item_name,category,count_unit,par_level,supplier_id,purchase_price,order_pack_size,is_active,supplier_reference,count_frequency,notes",
  "IT-1,Bath Towel,Linen,bundle,145,CAP-LINEN,12.50,1,true,BT-145,twice_weekly,Linen cupboard",
  "IT-2,Biscuits,Consumables,pack,16,,,1,false,,weekly,Discontinued line",
  "IT-3,Handwash,Consumables,bottle,,SUP-2,2.75,,yes,HW-1,daily,",
  "IT-4,Floor Cleaner,Consumables,each,5,CAP-LINEN,0.99,,0,FC-5,monthly,",
  "",
].join("\n");

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "staycrew-stocktake-import-"));
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1")]);
});

beforeEach(async () => {
  await fixture.reset();
});

afterAll(async () => {
  await fixture.reset();
  await rm(tempDir, { recursive: true, force: true });
  await Promise.all([owner.close(), runtime.close()]);
});

async function catalogueFiles(name: string, items = ITEMS, suppliers = SUPPLIERS): Promise<{
  items: string;
  suppliers: string;
}> {
  const itemsPath = join(tempDir, `${name}-items.csv`);
  const suppliersPath = join(tempDir, `${name}-suppliers.csv`);
  await Promise.all([writeFile(itemsPath, items), writeFile(suppliersPath, suppliers)]);
  return { items: itemsPath, suppliers: suppliersPath };
}

async function rowCount(table: string): Promise<number> {
  return Number((await owner.query(`SELECT count(*) AS count FROM staycrew.${table}`)).rows[0].count);
}

async function item(importKey: string): Promise<Record<string, unknown>> {
  return (await owner.query(
    "SELECT * FROM staycrew.stocktake_items WHERE import_key = $1", [importKey],
  )).rows[0] as Record<string, unknown>;
}

describe("Stocktake importer: dry run", () => {
  it("validates and reports totals without writing any row", async () => {
    const files = await catalogueFiles("dry-run");
    const summary = await importStocktakeCatalogue({ ...files, target: runtime, dryRun: true });

    expect(summary).toEqual({
      dry_run: true,
      suppliers: { total: 2, existing: 0, created: 2 },
      categories: { total: 2, existing: 0, created: 2 },
      items: { total: 4, existing: 0, created: 4, without_supplier: 1, without_par: 1, without_price: 2 },
    });
    expect(await rowCount("stocktake_suppliers")).toBe(0);
    expect(await rowCount("stocktake_categories")).toBe(0);
    expect(await rowCount("stocktake_items")).toBe(0);
    expect(await rowCount("stocktake_settings")).toBe(0);
    expect(await rowCount("stocktake_events")).toBe(0);
  });

  it("rejects an active-name collision on a different import key without writing or advancing sequences", async () => {
    await fixture.item({ name: "Bath Towel" });
    const files = await catalogueFiles("dry-run-name-conflict");

    async function sequences(): Promise<Record<string, unknown>[]> {
      return (await owner.query(
        `SELECT 'suppliers' AS name, last_value, is_called FROM staycrew.stocktake_suppliers_id_seq
         UNION ALL SELECT 'categories', last_value, is_called FROM staycrew.stocktake_categories_id_seq
         UNION ALL SELECT 'items', last_value, is_called FROM staycrew.stocktake_items_id_seq
         ORDER BY name`,
      )).rows;
    }

    const beforeSequences = await sequences();
    let message = "";
    try {
      await importStocktakeCatalogue({ ...files, target: runtime, dryRun: true });
      throw new Error("Expected the dry run to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(StocktakeImportError);
      message = (error as Error).message;
    }

    expect(message).toMatch(/items row 2: name conflicts with an existing active item/);
    expect(message).not.toContain("Bath Towel");
    expect(await rowCount("stocktake_suppliers")).toBe(0);
    expect(await rowCount("stocktake_categories")).toBe(1);
    expect(await rowCount("stocktake_items")).toBe(1);
    expect(await rowCount("stocktake_events")).toBe(0);
    // The dry run itself only read rows, so no identity sequence advanced.
    expect(await sequences()).toEqual(beforeSequences);

    // The real import still reaches the same database conflict and rolls back.
    await expect(importStocktakeCatalogue({ ...files, target: runtime }))
      .rejects.toThrow(/database: .*No rows were written/);
    expect(await rowCount("stocktake_items")).toBe(1);
  });
});

describe("Stocktake importer: one transactional insert", () => {
  it("inserts missing suppliers, categories and items with approved defaults", async () => {
    const files = await catalogueFiles("insert");
    const summary = await importStocktakeCatalogue({ ...files, target: runtime });

    expect(summary).toEqual({
      dry_run: false,
      suppliers: { total: 2, existing: 0, created: 2 },
      categories: { total: 2, existing: 0, created: 2 },
      items: { total: 4, existing: 0, created: 4, without_supplier: 1, without_par: 1, without_price: 2 },
    });

    const suppliers = (await owner.query(
      "SELECT code, name, email, order_days, cover_day, cover_pct, active FROM staycrew.stocktake_suppliers ORDER BY code",
    )).rows;
    expect(suppliers).toEqual([
      {
        code: "CAP-LINEN", name: "Capital Linen", email: "orders@example.test",
        order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 10, active: true,
      },
      {
        code: "SUP-2", name: "Second Supplier", email: null,
        order_days: [1, 4], cover_day: null, cover_pct: 0, active: true,
      },
    ]);
    expect((await owner.query(
      "SELECT name FROM staycrew.stocktake_categories ORDER BY name",
    )).rows).toEqual([{ name: "Consumables" }, { name: "Linen" }]);
    // The High TO switch starts off, so no settings row is created.
    expect(await rowCount("stocktake_settings")).toBe(0);

    const towel = await item("IT-1");
    expect(towel).toMatchObject({
      name: "Bath Towel", count_unit: "bundle", par: 145, purchase_price: 12.5,
      supplier_reference: "BT-145", notes: "Linen cupboard", count_frequency: "twice_weekly",
      high_to_pct: 15, active: true,
    });
    const linen = (await owner.query("SELECT id FROM staycrew.stocktake_categories WHERE name = 'Linen'")).rows[0];
    const capital = (await owner.query("SELECT id FROM staycrew.stocktake_suppliers WHERE code = 'CAP-LINEN'")).rows[0];
    expect(Number(towel.category_id)).toBe(Number(linen.id));
    expect(Number(towel.supplier_id)).toBe(Number(capital.id));

    const biscuits = await item("IT-2");
    expect(biscuits).toMatchObject({
      par: 16, purchase_price: null, supplier_id: null, notes: 'Contains "quoted" text',
    });
    expect(await item("IT-3")).toMatchObject({ par: null, purchase_price: null });
    const cleaner = await item("IT-4");
    const second = (await owner.query("SELECT id FROM staycrew.stocktake_suppliers WHERE code = 'SUP-2'")).rows[0];
    expect(Number(cleaner.supplier_id)).toBe(Number(second.id));
    expect(cleaner.purchase_price).toBe(0.99);
  });

  it("preserves Admin edits on a repeat import", async () => {
    const files = await catalogueFiles("repeat");
    await importStocktakeCatalogue({ ...files, target: runtime });

    await owner.query(
      "UPDATE staycrew.stocktake_items SET name = 'Bath Towel (Admin)', par = 200 WHERE import_key = 'IT-1'",
    );
    await owner.query(
      "UPDATE staycrew.stocktake_suppliers SET name = 'Capital Linen Admin' WHERE code = 'CAP-LINEN'",
    );
    await owner.query(
      "UPDATE staycrew.stocktake_categories SET name = 'Linen Admin' WHERE name = 'Linen'",
    );

    const summary = await importStocktakeCatalogue({ ...files, target: runtime });
    expect(summary.suppliers.created).toBe(0);
    expect(summary.categories.created).toBe(0);
    expect(summary.items.created).toBe(0);

    expect(await item("IT-1")).toMatchObject({ name: "Bath Towel (Admin)", par: 200 });
    expect((await owner.query(
      "SELECT name FROM staycrew.stocktake_suppliers WHERE code = 'CAP-LINEN'",
    )).rows[0].name).toBe("Capital Linen Admin");
    expect((await owner.query(
      "SELECT name FROM staycrew.stocktake_categories ORDER BY name",
    )).rows).toEqual([{ name: "Consumables" }, { name: "Linen Admin" }]);
    expect(await rowCount("stocktake_items")).toBe(4);
  });

  it("rolls every row back when one insert conflicts with existing data", async () => {
    // An Admin-created item with a different import key but the same active name.
    await fixture.item({ name: "Bath Towel" });
    const files = await catalogueFiles("rollback");

    let message = "";
    try {
      await importStocktakeCatalogue({ ...files, target: runtime });
      throw new Error("Expected the import to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(StocktakeImportError);
      message = (error as Error).message;
    }

    expect(message).toMatch(/database: .*No rows were written/);
    expect(message).not.toContain("Bath Towel");
    expect(await rowCount("stocktake_suppliers")).toBe(0);
    expect(await rowCount("stocktake_items")).toBe(1);
    expect((await owner.query(
      "SELECT count(*) AS count FROM staycrew.stocktake_items WHERE import_key = 'IT-1'",
    )).rows[0].count).toBe(0);
    expect((await owner.query(
      "SELECT count(*) AS count FROM staycrew.stocktake_categories WHERE name IN ('Linen', 'Consumables')",
    )).rows[0].count).toBe(0);
    expect(await rowCount("stocktake_events")).toBe(0);
  });

  it("writes nothing when validation fails", async () => {
    const duplicate = ITEMS.replace("IT-2", "IT-1");
    const files = await catalogueFiles("invalid", duplicate);
    await expect(importStocktakeCatalogue({ ...files, target: runtime }))
      .rejects.toThrow(/items row 3: item_id repeats an earlier row/);
    expect(await rowCount("stocktake_suppliers")).toBe(0);
    expect(await rowCount("stocktake_items")).toBe(0);

    const invalidPrice = await catalogueFiles(
      "invalid-price",
      ITEMS.replace("CAP-LINEN,12.50,", "CAP-LINEN,1.234,"),
    );
    await expect(importStocktakeCatalogue({ ...invalidPrice, target: runtime }))
      .rejects.toThrow(/items row 2: purchase_price must be/);
    expect(await rowCount("stocktake_suppliers")).toBe(0);
    expect(await rowCount("stocktake_items")).toBe(0);
  });

  it("reports existing rows on a later dry run without changing them", async () => {
    const files = await catalogueFiles("later-dry-run");
    await importStocktakeCatalogue({ ...files, target: runtime });
    const before = await rowCount("stocktake_items");

    const summary = await importStocktakeCatalogue({ ...files, target: runtime, dryRun: true });
    expect(summary.dry_run).toBe(true);
    expect(summary.suppliers).toEqual({ total: 2, existing: 2, created: 0 });
    expect(summary.categories).toEqual({ total: 2, existing: 2, created: 0 });
    expect(summary.items).toEqual({
      total: 4, existing: 4, created: 0, without_supplier: 1, without_par: 1, without_price: 2,
    });
    expect(await rowCount("stocktake_items")).toBe(before);
  });
});

describe("Stocktake importer: owner-supplied headers", () => {
  it("dry-runs and imports the exact owner header layout with active and inactive rows", async () => {
    const files = await catalogueFiles("owner-headers", OWNER_ITEMS, OWNER_SUPPLIERS);

    const dryRun = await importStocktakeCatalogue({ ...files, target: runtime, dryRun: true });
    expect(dryRun).toEqual({
      dry_run: true,
      suppliers: { total: 2, existing: 0, created: 2 },
      categories: { total: 2, existing: 0, created: 2 },
      items: { total: 4, existing: 0, created: 4, without_supplier: 1, without_par: 1, without_price: 1 },
    });
    expect(await rowCount("stocktake_suppliers")).toBe(0);
    expect(await rowCount("stocktake_categories")).toBe(0);
    expect(await rowCount("stocktake_items")).toBe(0);

    const summary = await importStocktakeCatalogue({ ...files, target: runtime });
    expect(summary).toEqual({
      dry_run: false,
      suppliers: { total: 2, existing: 0, created: 2 },
      categories: { total: 2, existing: 0, created: 2 },
      items: { total: 4, existing: 0, created: 4, without_supplier: 1, without_par: 1, without_price: 1 },
    });

    expect((await owner.query(
      `SELECT code, name, email, phone, website_url, order_days, cover_day, cover_pct, active
       FROM staycrew.stocktake_suppliers ORDER BY code`,
    )).rows).toEqual([
      {
        code: "CAP-LINEN", name: "Capital Linen", email: "orders@example.test",
        phone: "0000 0000", website_url: "https://example.test",
        order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 10, active: true,
      },
      {
        code: "SUP-2", name: "Second Supplier", email: "second@example.test",
        phone: "1111 1111", website_url: null,
        order_days: [1, 4], cover_day: null, cover_pct: 0, active: true,
      },
    ]);

    const towel = await item("IT-1");
    expect(towel).toMatchObject({
      name: "Bath Towel", count_unit: "bundle", par: 145, purchase_price: 12.5,
      supplier_reference: "BT-145", notes: "Linen cupboard", count_frequency: "twice_weekly",
      high_to_pct: 15, active: true,
    });
    const capital = (await owner.query("SELECT id FROM staycrew.stocktake_suppliers WHERE code = 'CAP-LINEN'")).rows[0];
    const second = (await owner.query("SELECT id FROM staycrew.stocktake_suppliers WHERE code = 'SUP-2'")).rows[0];
    expect(Number(towel.supplier_id)).toBe(Number(capital.id));

    const biscuits = await item("IT-2");
    expect(biscuits).toMatchObject({
      par: 16, purchase_price: null, supplier_id: null, active: false,
    });
    const handwash = await item("IT-3");
    expect(handwash).toMatchObject({ purchase_price: 2.75, active: true });
    expect(Number(handwash.supplier_id)).toBe(Number(second.id));
    expect(await item("IT-4")).toMatchObject({ purchase_price: 0.99, active: false });
    expect(await rowCount("stocktake_events")).toBe(0);
    expect(await rowCount("stocktake_settings")).toBe(0);
  });

  it("rejects a display name in the owner supplier_id column instead of matching it by name", async () => {
    // "Second Supplier" is the display name of SUP-2, not its stable source ID.
    const displayNameValue = OWNER_ITEMS.replace(",SUP-2,2.75,", ",Second Supplier,2.75,");
    const files = await catalogueFiles("owner-supplier-name", displayNameValue);

    let message = "";
    try {
      await importStocktakeCatalogue({ ...files, target: runtime, dryRun: true });
      throw new Error("Expected the dry run to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(StocktakeImportError);
      message = (error as Error).message;
    }

    expect(message).toMatch(/items row 4: supplier does not match the suppliers file/);
    expect(message).not.toContain("Second Supplier");
    expect(await rowCount("stocktake_suppliers")).toBe(0);
    expect(await rowCount("stocktake_items")).toBe(0);

    await expect(importStocktakeCatalogue({ ...files, target: runtime }))
      .rejects.toThrow(/items row 4: supplier does not match the suppliers file/);
    expect(await rowCount("stocktake_suppliers")).toBe(0);
    expect(await rowCount("stocktake_items")).toBe(0);
  });

  it("applies the partial unique index to active imported names only", async () => {
    // An existing active item with the same name as an inactive imported row
    // is legal, so neither the dry run nor the transaction may reject it.
    await fixture.item({ name: "Bath Towel" });
    const inactiveDuplicate = OWNER_ITEMS
      .replace("IT-1,Bath Towel", "IT-1,Hand Towel")
      .replace("IT-2,Biscuits", "IT-2,Bath Towel");
    const files = await catalogueFiles("owner-inactive-name", inactiveDuplicate);

    const dryRun = await importStocktakeCatalogue({ ...files, target: runtime, dryRun: true });
    expect(dryRun.items.created).toBe(4);
    expect(await rowCount("stocktake_items")).toBe(1);

    const summary = await importStocktakeCatalogue({ ...files, target: runtime });
    expect(summary.items.created).toBe(4);
    expect((await owner.query(
      "SELECT active FROM staycrew.stocktake_items WHERE import_key = 'IT-2'",
    )).rows).toEqual([{ active: false }]);
    expect(await rowCount("stocktake_items")).toBe(5);

    // An active duplicate still fails both the dry run and the transaction.
    const activeDuplicate = [
      OWNER_ITEMS.split("\n")[0],
      "IT-9,Bath Towel,Consumables,each,5,,,1,true,,weekly,",
      "",
    ].join("\n");
    const activeFiles = await catalogueFiles("owner-active-name", activeDuplicate);
    await expect(importStocktakeCatalogue({ ...activeFiles, target: runtime, dryRun: true }))
      .rejects.toThrow(/items row 2: name conflicts with an existing active item/);
    expect(await rowCount("stocktake_items")).toBe(5);
    await expect(importStocktakeCatalogue({ ...activeFiles, target: runtime }))
      .rejects.toThrow(/database: .*No rows were written/);
    expect(await rowCount("stocktake_items")).toBe(5);
  });
});
