import { describe, expect, it } from "vitest";
import { parseCatalogueInput, parseCsv, StocktakeImportError } from "./import-stocktake.ts";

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
  'IT-5,"Multi\nline",Consumables,each,1,CAP-LINEN,1.00,,"Note\nline two",daily,',
  "",
].join("\n");

// The owner-supplied header lines, used exactly as received. Values are
// invented for the synthetic release-style check.
const OWNER_SUPPLIERS = [
  "supplier_id,supplier_name,contact_email,contact_phone,website_url",
  "CAP-LINEN,Capital Linen,orders@example.test,0000 0000,https://example.test",
  "SUP-2,Second Supplier,,,",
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

function errorMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(StocktakeImportError);
    return (error as Error).message;
  }
  throw new Error("Expected a StocktakeImportError");
}

describe("Stocktake importer CSV parsing", () => {
  it("handles quoted commas, escaped quotes and newlines inside a field", () => {
    const csv = 'a,b,c\r\n"1,2","he said ""hi""","line one\nline two"\r\n';
    expect(parseCsv(csv)).toEqual([["a", "b", "c"], ["1,2", 'he said "hi"', "line one\nline two"]]);
  });

  it("ignores a leading BOM and a trailing blank line", () => {
    expect(parseCsv("﻿a,b\n1,2\n")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("refuses an unterminated quoted field without printing file contents", () => {
    const message = errorMessage(() => parseCsv('a,b\n1,"unterminated'));
    expect(message).toMatch(/csv: unterminated quoted field/);
  });

  it("refuses a quote character in the middle of an unquoted field", () => {
    const message = errorMessage(() => parseCsv('a,b\n1,2"x\n'));
    expect(message).toMatch(/csv: quote character in an unquoted field/);
    expect(message).not.toContain("2");
  });

  it("refuses characters after a closing quote", () => {
    const message = errorMessage(() => parseCsv('a,b\n1,"2"x\n'));
    expect(message).toMatch(/csv: characters after a closing quote/);
    expect(message).not.toContain("x");
  });

  it("reports malformed member files with safe file and row context", () => {
    const middle = errorMessage(() =>
      parseCatalogueInput(ITEMS.replace("Bath Towel", 'Bath "Towel"'), SUPPLIERS));
    expect(middle).toMatch(/items row 2: quote character in an unquoted field/);
    expect(middle).not.toContain("Bath");

    const trailing = errorMessage(() =>
      parseCatalogueInput(ITEMS.replace("Bath Towel", '"Bath Towel"x'), SUPPLIERS));
    expect(trailing).toMatch(/items row 2: characters after a closing quote/);
    expect(trailing).not.toContain("Bath");
  });
});

describe("Stocktake importer validation", () => {
  it("parses suppliers and items, resolves supplier code or name and ignores order_pack_size", () => {
    const parsed = parseCatalogueInput(ITEMS, SUPPLIERS);
    expect(parsed.suppliers).toEqual([
      {
        code: "CAP-LINEN", name: "Capital Linen", email: "orders@example.test",
        phone: "0000 0000", website_url: "https://example.test",
      },
      { code: "SUP-2", name: "Second Supplier", email: null, phone: null, website_url: null },
    ]);
    expect(parsed.items).toHaveLength(5);
    expect(parsed.items[0]).toEqual({
      importKey: "IT-1", name: "Bath Towel", category: "Linen", countUnit: "bundle",
      par: 145, supplierCode: "CAP-LINEN", purchasePrice: 12.5,
      supplierReference: "BT-145", notes: "Linen cupboard", countFrequency: "twice_weekly",
      active: true,
    });
    expect(parsed.items[1]).toMatchObject({
      supplierCode: null, par: 16, purchasePrice: null, notes: 'Contains "quoted" text',
    });
    expect(parsed.items[2]).toMatchObject({ par: null, purchasePrice: null });
    expect(parsed.items[3]).toMatchObject({ supplierCode: "SUP-2", purchasePrice: 0.99 });
    expect(parsed.items[4]).toMatchObject({
      name: "Multi\nline", notes: "Note\nline two", purchasePrice: 1,
    });
    for (const item of parsed.items) expect("order_pack_size" in item).toBe(false);
    expect([...new Set(parsed.items.map((item) => item.category))]).toEqual(["Linen", "Consumables"]);
  });

  it("refuses duplicate supplier codes and names with a row location", () => {
    const duplicateCode = errorMessage(() =>
      parseCatalogueInput(ITEMS, SUPPLIERS.replace("SUP-2", "CAP-LINEN")));
    expect(duplicateCode).toMatch(/suppliers row 3: code repeats an earlier row/);

    const duplicateName = errorMessage(() =>
      parseCatalogueInput(ITEMS, SUPPLIERS.replace("Second Supplier", "capital linen")));
    expect(duplicateName).toMatch(/suppliers row 3: name repeats an earlier row/);
  });

  it("refuses duplicate item identifiers and names with a row location", () => {
    expect(errorMessage(() => parseCatalogueInput(ITEMS.replace("IT-2", "IT-1"), SUPPLIERS)))
      .toMatch(/items row 3: item_id repeats an earlier row/);
    expect(errorMessage(() => parseCatalogueInput(ITEMS.replace("Biscuits", "Bath Towel"), SUPPLIERS)))
      .toMatch(/items row 3: name repeats an earlier row/);
  });

  it("refuses an unknown supplier without printing the supplier value", () => {
    const message = errorMessage(() =>
      parseCatalogueInput(ITEMS.replace("Second Supplier", "Missing Supplier"), SUPPLIERS));
    expect(message).toMatch(/items row 5: supplier does not match the suppliers file/);
    expect(message).not.toContain("Missing Supplier");
  });

  it("refuses blank required item fields", () => {
    expect(errorMessage(() => parseCatalogueInput(ITEMS.replace("IT-1,Bath Towel,Linen,", "IT-1,Bath Towel,,"), SUPPLIERS)))
      .toMatch(/items row 2: category must not be blank/);
    expect(errorMessage(() => parseCatalogueInput(ITEMS.replace(",bundle,", ",,"), SUPPLIERS)))
      .toMatch(/items row 2: count_unit must not be blank/);
    expect(errorMessage(() => parseCatalogueInput(ITEMS.replace("IT-1,Bath Towel", "IT-1,"), SUPPLIERS)))
      .toMatch(/items row 2: name must not be blank/);
    expect(errorMessage(() => parseCatalogueInput(ITEMS.replace("IT-1,", ","), SUPPLIERS)))
      .toMatch(/items row 2: item_id must not be blank/);
  });

  it("refuses invalid PAR, price and frequency values without printing them", () => {
    const par = errorMessage(() =>
      parseCatalogueInput(ITEMS.replace("bundle,145,", "bundle,10.5,"), SUPPLIERS));
    expect(par).toMatch(/items row 2: par must be a whole number/);
    expect(par).not.toContain("10.5");

    const price = errorMessage(() =>
      parseCatalogueInput(ITEMS.replace("CAP-LINEN,12.50,", "CAP-LINEN,1.234,"), SUPPLIERS));
    expect(price).toMatch(/items row 2: purchase_price must be a nonnegative number/);
    expect(price).not.toContain("1.234");

    const frequency = errorMessage(() =>
      parseCatalogueInput(ITEMS.replace(",twice_weekly,", ",hourly,"), SUPPLIERS));
    expect(frequency).toMatch(/items row 2: count_frequency must be/);
    expect(frequency).not.toContain("hourly");
  });

  it("refuses an out-of-range PAR and a blank frequency", () => {
    expect(errorMessage(() => parseCatalogueInput(ITEMS.replace("bundle,145,", "bundle,100000,"), SUPPLIERS)))
      .toMatch(/items row 2: par must be a whole number from 0 to 99999/);
    expect(errorMessage(() => parseCatalogueInput(ITEMS.replace(",twice_weekly,", ",,"), SUPPLIERS)))
      .toMatch(/items row 2: count_frequency must be/);
  });

  it("refuses a file missing a required header", () => {
    const header = "item_id,name,category,count_unit,par,supplier,purchase_price,supplier_reference,notes,count_frequency,order_pack_size";
    const withoutUnit = ITEMS.replace(header, header.replace("count_unit,", ""));
    expect(errorMessage(() => parseCatalogueInput(withoutUnit, SUPPLIERS)))
      .toMatch(/header: missing required column "count_unit"/);
  });

  it("accepts optional supplier contact columns being absent", () => {
    const minimal = "code,name\nCAP-LINEN,Capital Linen\nSUP-2,Second Supplier\n";
    const parsed = parseCatalogueInput(ITEMS, minimal);
    expect(parsed.suppliers[0]).toEqual({
      code: "CAP-LINEN", name: "Capital Linen", email: null, phone: null, website_url: null,
    });
  });
});

describe("Stocktake importer owner-supplied headers", () => {
  it("accepts the exact owner headers and maps their fields to the database columns", () => {
    const parsed = parseCatalogueInput(OWNER_ITEMS, OWNER_SUPPLIERS);
    expect(parsed.suppliers).toEqual([
      {
        code: "CAP-LINEN", name: "Capital Linen", email: "orders@example.test",
        phone: "0000 0000", website_url: "https://example.test",
      },
      { code: "SUP-2", name: "Second Supplier", email: null, phone: null, website_url: null },
    ]);
    expect(parsed.items[0]).toEqual({
      importKey: "IT-1", name: "Bath Towel", category: "Linen", countUnit: "bundle",
      par: 145, supplierCode: "CAP-LINEN", purchasePrice: 12.5,
      supplierReference: "BT-145", notes: "Linen cupboard", countFrequency: "twice_weekly",
      active: true,
    });
    expect(parsed.items[1]).toEqual({
      importKey: "IT-2", name: "Biscuits", category: "Consumables", countUnit: "pack",
      par: 16, supplierCode: null, purchasePrice: null,
      supplierReference: null, notes: "Discontinued line", countFrequency: "weekly",
      active: false,
    });
    expect(parsed.items[2]).toMatchObject({
      supplierCode: "SUP-2", purchasePrice: 2.75, active: true,
    });
    expect(parsed.items[3]).toMatchObject({ purchasePrice: 0.99, active: false });
    for (const item of parsed.items) expect("order_pack_size" in item).toBe(false);
  });

  it("resolves the item supplier_id through the suppliers file supplier_id", () => {
    const unknown = errorMessage(() =>
      parseCatalogueInput(OWNER_ITEMS.replace(",SUP-2,2.75,", ",SUP-404,2.75,"), OWNER_SUPPLIERS));
    expect(unknown).toMatch(/items row 4: supplier does not match the suppliers file/);
    expect(unknown).not.toContain("SUP-404");
  });

  it("refuses a display name in the owner supplier_id column without falling back to the name", () => {
    // "Second Supplier" is the display name of SUP-2, not its stable source ID.
    const message = errorMessage(() =>
      parseCatalogueInput(OWNER_ITEMS.replace(",SUP-2,2.75,", ",Second Supplier,2.75,"), OWNER_SUPPLIERS));
    expect(message).toMatch(/items row 4: supplier does not match the suppliers file/);
    expect(message).not.toContain("Second Supplier");
  });

  it("accepts explicit boolean encodings for is_active", () => {
    const header = "item_id,item_name,category,count_unit,par_level,supplier_id,purchase_price,order_pack_size,is_active,supplier_reference,count_frequency,notes";
    const encodings: [string, boolean][] = [
      ["true", true], ["FALSE", false], ["1", true], ["0", false],
      ["yes", true], ["no", false], ["t", true], ["f", false], ["y", true], ["n", false],
    ];
    for (const [value, expected] of encodings) {
      const csv = [header, `IT-1,Bath Towel,Linen,bundle,145,SUP-2,12.50,1,${value},,weekly,`, ""].join("\n");
      expect(parseCatalogueInput(csv, OWNER_SUPPLIERS).items[0].active).toBe(expected);
    }
  });

  it("refuses an invalid is_active encoding without printing the value", () => {
    const message = errorMessage(() =>
      parseCatalogueInput(OWNER_ITEMS.replace(",true,BT-145,", ",maybe,BT-145,"), OWNER_SUPPLIERS));
    expect(message).toMatch(/items row 2: is_active must be/);
    expect(message).not.toContain("maybe");
  });

  it("defaults a blank or absent is_active value to active", () => {
    const blank = parseCatalogueInput(
      OWNER_ITEMS.replace(",true,BT-145,", ",,BT-145,"), OWNER_SUPPLIERS);
    expect(blank.items[0].active).toBe(true);
    const absent = parseCatalogueInput(ITEMS, SUPPLIERS);
    expect(absent.items.every((item) => item.active)).toBe(true);
  });

  it("applies the active-name duplicate rule like the partial unique index", () => {
    // An active row may share a name with an inactive row.
    const mixed = OWNER_ITEMS.replace("IT-2,Biscuits", "IT-2,Bath Towel");
    const parsed = parseCatalogueInput(mixed, OWNER_SUPPLIERS);
    expect(parsed.items.filter((item) => item.name === "Bath Towel").map((item) => item.active))
      .toEqual([true, false]);

    // Two inactive rows may share a name because only one active name is unique.
    const bothInactive = mixed.replace(",true,BT-145,", ",false,BT-145,");
    expect(() => parseCatalogueInput(bothInactive, OWNER_SUPPLIERS)).not.toThrow();

    // Two active rows may not.
    const duplicateActive = mixed.replace(",false,,weekly,", ",true,,weekly,");
    expect(errorMessage(() => parseCatalogueInput(duplicateActive, OWNER_SUPPLIERS)))
      .toMatch(/items row 3: name repeats an earlier row/);
  });
});
