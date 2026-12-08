import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection } from "../db/connection.ts";
import { listItems, updateItem } from "./catalogue.ts";
import { importItems, parseItems } from "./import.ts";

const items = "\uFEFFname\tcategory\tpar\thas_photo\r\nSheet\tCapital Linen\t100 bundles\tyes\r\nDouble Tape\tSR & Clutch\t2\tno\r\nDouble Tape\tSR & Clutch\t4\tyes\r\nFoam\tConsumables\t\tno\r\n";
const suppliers = "name\tsupplier\tunit\nSheet\tLinen Co\t1 bundle\nDouble Tape\tTape shop\t1 roll\n";

it("parses bundle targets and nullable fields and reports duplicate names without merging their distinct targets", () => {
  const imported = parseItems(items, suppliers);
  expect(imported.collisions).toEqual(["Double Tape"]);
  expect(imported.items).toMatchObject([
    { name: "Sheet", par: 100, par_unit: "bundles", supplier: "Linen Co", unit: "1 bundle", stocktake_type: "capital_linen", has_photo: true },
    { name: "Double Tape", par: 2, stocktake_type: "stock", supplier: "Tape shop" }, { name: "Double Tape", par: 4, supplier: null },
    { name: "Foam", par: null, supplier: null, unit: null, has_photo: false },
  ]);
});

it("reuses imported rows after renames and par edits, and only fills missing fields", async () => {
  const db = createConnection(":memory:");
  const parsed = parseItems(items, suppliers);
  expect(await importItems(db, parsed)).toEqual({ created: 4, updated: 0, collisions: ["Double Tape"] });
  const catalogue = await listItems(db);
  const foam = catalogue.find((item) => item.name === "Foam")!;
  const tape = catalogue.find((item) => item.name === "Double Tape" && item.par === 2)!;
  const sheet = catalogue.find((item) => item.name === "Sheet")!;
  await updateItem(db, foam.id, { supplier: "Hand-entered", active: false });
  await updateItem(db, tape.id, { name: "Double Tape (standard)", par: 9, supplier: "Different shop", unit: "box" });
  await updateItem(db, sheet.id, { par: 110, unit: null });
  expect(await importItems(db, parsed)).toEqual({ created: 0, updated: 1, collisions: ["Double Tape"] });
  expect(await importItems(db, parsed)).toEqual({ created: 0, updated: 0, collisions: ["Double Tape"] });
  expect(await importItems(db, parseItems(items.replace("100 bundles", "120 bundles"), suppliers)))
    .toEqual({ created: 0, updated: 0, collisions: ["Double Tape"] });
  const after = await listItems(db, { includeInactive: true });
  expect(after).toHaveLength(4);
  expect(after.find((item) => item.id === tape.id)).toMatchObject({ name: "Double Tape (standard)", par: 9, supplier: "Different shop", unit: "box" });
  expect(after.find((item) => item.id === sheet.id)).toMatchObject({ par: 110, unit: "1 bundle" });
  expect(after.find((item) => item.id === foam.id)).toMatchObject({ supplier: "Hand-entered", active: false });
  db.close();
});

it("adopts rows from a legacy import even when an admin has changed their par", async () => {
  const db = createConnection(":memory:");
  db.exec("INSERT INTO stock_items (name, category, stocktake_type, par) VALUES ('Sheet', 'Capital Linen', 'capital_linen', 110)");
  const parsed = parseItems(items, suppliers);
  expect(await importItems(db, parsed)).toMatchObject({ created: 3, updated: 1 });
  await updateItem(db, 1, { name: "Linen sheet" });
  expect(await importItems(db, parsed)).toMatchObject({ created: 0, updated: 0 });
  expect(await listItems(db)).toContainEqual(expect.objectContaining({ id: 1, name: "Linen sheet", par: 110 }));
  db.close();
});

it("reports malformed data before any database writes", () => {
  expect(() => parseItems(items.replace("100 bundles", "100.5 bundles"), suppliers)).toThrow(/row 2.*par/i);
  expect(() => parseItems(items, suppliers.replace("Sheet", "Missing item"))).toThrow(/row 2.*catalogue/i);
});

it("prints a readable collision warning with the source assignment and resolution", () => {
  const directory = mkdtempSync(join(tmpdir(), "staycrew-stock-import-"));
  const itemsPath = join(directory, "items.tsv");
  const suppliersPath = join(directory, "suppliers.tsv");
  writeFileSync(itemsPath, items);
  writeFileSync(suppliersPath, suppliers);
  try {
    const script = fileURLToPath(new URL("../../scripts/import-stock-items.ts", import.meta.url));
    const result = spawnSync(process.execPath, [script, itemsPath, suppliersPath], {
      env: { ...process.env, DATABASE_URL: "", DB_PATH: ":memory:" }, encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Created 4");
    expect(result.stderr).toMatch(/Double Tape.*first row.*par 2.*rename.*assign/i);
  } finally { unlinkSync(itemsPath); unlinkSync(suppliersPath); rmdirSync(directory); }
});
