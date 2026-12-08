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

function rowSignature({ name, category, par }: Pick<StockItem, "name" | "category" | "par">): string {
  return JSON.stringify([name, category, par]);
}

type ImportedRow = StockItem & { import_key: string | null };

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
    const key = rowSignature(item);
    if (!items.has(key)) items.set(key, { ...item, has_photo: photo === "yes" });
  }
  for (const [name, { location }] of suppliers) {
    if (!names.has(name)) throw new Error(`${location} refers to an item missing from the catalogue.`);
  }
  return { items: [...items.values()], collisions: [...collisions].sort() };
}

function importStatements(items: ParsedCatalogue["items"], existing: ImportedRow[]) {
  const linked = new Map(existing.filter((row) => row.import_key !== null).map((row) => [row.import_key, row]));
  const legacy = new Set(existing.filter((row) => row.import_key === null));
  const occurrences = new Map<string, number>();
  // Match exact legacy rows before looking for a changed par in the same category.
  const matches = items.map((item) => {
    // The export has no row IDs, so duplicate names in one category use their relative file order.
    const group = JSON.stringify([item.name, item.category]);
    const occurrence = (occurrences.get(group) ?? 0) + 1;
    occurrences.set(group, occurrence);
    const key = JSON.stringify([item.name, item.category, occurrence]);
    const current = linked.get(key) ?? [...legacy].find((row) => rowSignature(row) === rowSignature(item));
    if (current) legacy.delete(current);
    return { item, key, current };
  });
  const sameItem = (a: ItemRecord, b: ItemRecord) => a.name === b.name && a.category === b.category;
  return matches.map(({ item, key, current }) => {
    if (!current && matches.filter((match) => !match.current && sameItem(match.item, item)).length === 1) {
      const candidates = [...legacy].filter((row) => sameItem(row, item));
      if (candidates.length === 1) current = candidates[0];
    }
    if (!current) return {
      sql: `INSERT INTO stock_items (name, category, par, par_unit, supplier, unit, stocktake_type, import_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [item.name, item.category, item.par, item.par_unit, item.supplier, item.unit, item.stocktake_type, key],
      created: 1, updated: 0,
    };
    const supplier = current.supplier ?? item.supplier;
    const unit = current.unit ?? item.unit;
    const parUnit = current.par_unit ?? (current.stocktake_type === item.stocktake_type ? item.par_unit : null);
    const updated = Number(supplier !== current.supplier || unit !== current.unit || parUnit !== current.par_unit);
    return updated || current.import_key === null ? {
      sql: "UPDATE stock_items SET supplier = ?, unit = ?, par_unit = ?, import_key = ? WHERE id = ?",
      args: [supplier, unit, parUnit, key, current.id], created: 0, updated,
    } : null;
  }).filter((statement) => statement !== null);
}

export async function importItems(db: ApplicationDatabase, parsed: ParsedCatalogue): Promise<{ created: number; updated: number; collisions: string[] }> {
  const read = "SELECT * FROM stock_items ORDER BY id";
  const result = (statements: ReturnType<typeof importStatements>) => ({
    created: statements.reduce((sum, statement) => sum + statement.created, 0),
    updated: statements.reduce((sum, statement) => sum + statement.updated, 0), collisions: parsed.collisions,
  });
  if (db instanceof PostgresDatabase) return db.transaction(async (client) => {
    // Serialize imports with other catalogue writers while matching rows to source keys.
    await client.query("LOCK TABLE staycrew.stock_items IN SHARE ROW EXCLUSIVE MODE");
    const statements = importStatements(parsed.items, await db.prepare(read).all() as ImportedRow[]);
    for (const { sql, args } of statements) await db.prepare(sql).run(...args);
    return result(statements);
  });
  return db.transaction(() => {
    const statements = importStatements(parsed.items, db.prepare(read).all() as ImportedRow[]);
    for (const { sql, args } of statements) db.prepare(sql).run(...args);
    return result(statements);
  }).immediate();
}
