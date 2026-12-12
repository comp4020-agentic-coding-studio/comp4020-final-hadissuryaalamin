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
