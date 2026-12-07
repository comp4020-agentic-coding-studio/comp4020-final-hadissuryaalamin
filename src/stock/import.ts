import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { toRecord, type ItemRecord, type StockItem } from "./catalogue.ts";

interface ParsedCatalogue {
  items: (ItemRecord & { has_photo: boolean })[];
  collisions: string[];
}

function rows(tsv: string, columns: string, label: string) {
  const [header, ...data] = tsv.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (header !== columns) throw new Error(`Unexpected ${label} header. Expected ${columns.replaceAll("\t", ", ")}.`);
  const length = columns.split("\t").length;
  return data.flatMap((line, index) => {
    if (!line.trim()) return [];
    const location = `${label} row ${index + 2}`;
    const cells = line.split("\t").map((cell) => cell.trim());
    if (cells.length !== length) throw new Error(`${location} must have ${length} columns.`);
    return [{ location, cells }];
  });
}

function itemKey({ name, category, par }: Pick<StockItem, "name" | "category" | "par">): string {
  return JSON.stringify([name, category, par]);
}

export function parseItems(tsv: string, suppliersTsv: string): ParsedCatalogue {
  const suppliers = new Map<string, { supplier: string | null; unit: string | null; location: string }>();
  for (const { location, cells: [name, supplier, unit] } of rows(suppliersTsv, "name\tsupplier\tunit", "Suppliers")) {
    if (!name || suppliers.has(name)) throw new Error(`${location} must have a unique, non-empty item name.`);
    suppliers.set(name, { supplier: supplier || null, unit: unit || null, location });
  }

  const names = new Set<string>();
  const collisions = new Set<string>();
  const items = new Map<string, ParsedCatalogue["items"][number]>();
  for (const { location, cells: [name, category, rawPar, photo] } of rows(tsv, "name\tcategory\tpar\thas_photo", "Catalogue")) {
    const target = /^(\d+)(?:\s+(bundles))?$/i.exec(rawPar!);
    if (rawPar && !target) throw new Error(`${location} has an invalid par.`);
    if (photo !== "yes" && photo !== "no") throw new Error(`${location} needs yes or no in has_photo.`);
    // A supplier row identifies one entry by name. A later duplicate remains unassigned.
    const assignment = names.has(name!) ? undefined : suppliers.get(name!);
    let item: ItemRecord;
    try {
      item = toRecord({ name: name!, category: category!, par: target ? Number(target[1]) : null,
        par_unit: target?.[2]?.toLowerCase() ?? null, supplier: assignment?.supplier, unit: assignment?.unit });
    } catch (error) {
      throw new Error(`${location}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (names.has(item.name)) collisions.add(item.name);
    names.add(item.name);
    const key = itemKey(item);
    if (!items.has(key)) items.set(key, { ...item, has_photo: photo === "yes" });
  }
  for (const [name, { location }] of suppliers) {
    if (!names.has(name)) throw new Error(`${location} refers to an item missing from the catalogue.`);
  }
  return { items: [...items.values()], collisions: [...collisions].sort() };
}

function changesFor(items: ParsedCatalogue["items"], existing: StockItem[]) {
  const byKey = new Map(existing.map((item) => [itemKey(item), item]));
  const inserts: ItemRecord[] = [];
  const updates: { id: number; supplier: string | null; unit: string | null; parUnit: string | null }[] = [];
  for (const item of items) {
    const current = byKey.get(itemKey(item));
    if (!current) { inserts.push(item); continue; }
    const supplier = item.supplier ?? current.supplier;
    const unit = item.unit ?? current.unit;
    const parUnit = item.par_unit ?? current.par_unit;
    if (supplier !== current.supplier || unit !== current.unit || parUnit !== current.par_unit) {
      updates.push({ id: current.id, supplier, unit, parUnit });
    }
  }
  return { inserts, updates };
}

export async function importItems(db: ApplicationDatabase, parsed: ParsedCatalogue): Promise<{ created: number; updated: number; collisions: string[] }> {
  const read = "SELECT * FROM stock_items ORDER BY id DESC";
  const insert = `INSERT INTO stock_items (name, category, par, par_unit, supplier, unit, stocktake_type) VALUES (?, ?, ?, ?, ?, ?, ?)`;
  const update = "UPDATE stock_items SET supplier = ?, unit = ?, par_unit = ? WHERE id = ?";
  if (db instanceof PostgresDatabase) return db.transaction(async (client) => {
    // Serialize imports with other catalogue writers while matching rows to source keys.
    await client.query("LOCK TABLE staycrew.stock_items IN SHARE ROW EXCLUSIVE MODE");
    const { inserts, updates } = changesFor(parsed.items, await db.prepare(read).all() as StockItem[]);
    for (const item of inserts) await db.prepare(insert).run(item.name, item.category, item.par, item.par_unit, item.supplier, item.unit, item.stocktake_type);
    for (const item of updates) await db.prepare(update).run(item.supplier, item.unit, item.parUnit, item.id);
    return { created: inserts.length, updated: updates.length, collisions: parsed.collisions };
  });
  return db.transaction(() => {
    const { inserts, updates } = changesFor(parsed.items, db.prepare(read).all() as StockItem[]);
    for (const item of inserts) db.prepare(insert).run(item.name, item.category, item.par, item.par_unit, item.supplier, item.unit, item.stocktake_type);
    for (const item of updates) db.prepare(update).run(item.supplier, item.unit, item.parUnit, item.id);
    return { created: inserts.length, updated: updates.length, collisions: parsed.collisions };
  }).immediate();
}
