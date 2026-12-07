import { expect, it } from "vitest";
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

it("is idempotent and preserves manual assignments when the export is blank", async () => {
  const db = createConnection(":memory:");
  const parsed = parseItems(items, suppliers);
  expect(await importItems(db, parsed)).toEqual({ created: 4, updated: 0, collisions: ["Double Tape"] });
  const foam = (await listItems(db)).find((item) => item.name === "Foam")!;
  await updateItem(db, foam.id, { supplier: "Hand-entered", active: false });
  expect(await importItems(db, parsed)).toEqual({ created: 0, updated: 0, collisions: ["Double Tape"] });
  expect((await listItems(db, { includeInactive: true })).find((item) => item.id === foam.id)).toMatchObject({ supplier: "Hand-entered", active: false });
  expect(await importItems(db, parseItems(items, suppliers.replace("Linen Co", "New supplier")))).toMatchObject({ created: 0, updated: 1 });
  db.close();
});

it("reports malformed data before any database writes", () => {
  expect(() => parseItems(items.replace("100 bundles", "100.5 bundles"), suppliers)).toThrow(/row 2.*par/i);
  expect(() => parseItems(items, suppliers.replace("Sheet", "Missing item"))).toThrow(/row 2.*catalogue/i);
});
