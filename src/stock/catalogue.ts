import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { PostgresRepository } from "../db/postgres-repository.ts";

export type StocktakeType = "stock" | "capital_linen";

export interface StockItem {
  id: number;
  name: string;
  category: string;
  unit: string | null;
  /** Target quantity to hold. Null when the item has none; never defaulted. */
  par: number | null;
  /** Only set for capital linen, which is counted in bundles ("bundles"). */
  par_unit: string | null;
  supplier: string | null;
  stocktake_type: StocktakeType;
  active: boolean;
}

export interface ItemFilter {
  type?: StocktakeType;
  category?: string;
  /** Retired items are hidden unless this is true. */
  includeInactive?: boolean;
}

export interface ItemInput {
  name: string;
  category: string;
  unit?: string | null;
  par?: number | null;
  par_unit?: string | null;
  supplier?: string | null;
  active?: boolean;
}

export type ItemPatch = Partial<ItemInput>;

/** A value the caller sent that the catalogue will not store. The message is safe to show a person. */
export class StockValidationError extends Error {}

export const CAPITAL_LINEN = "Capital Linen";

/** The category decides which stocktake session an item can be counted in. */
export function typeForCategory(category: string): StocktakeType {
  return category.trim().toLowerCase() === CAPITAL_LINEN.toLowerCase() ? "capital_linen" : "stock";
}

/** The columns that are stored, with `stocktake_type` already derived. */
export interface ItemRecord {
  name: string; category: string; unit: string | null; par: number | null;
  par_unit: string | null; supplier: string | null; stocktake_type: StocktakeType; active: boolean;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new StockValidationError(`${label} cannot be blank.`);
  return value.trim();
}

function optionalText(value: unknown, label: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new StockValidationError(`${label} must be text.`);
  return value.trim() === "" ? null : value.trim();
}

/** Largest par accepted. A par counts things on a shelf, so this is far above any real value. */
export const MAX_PAR = 1_000_000;

function parValue(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_PAR) {
    throw new StockValidationError(`Par must be a whole number from 0 to ${MAX_PAR.toLocaleString("en-AU")}, or left empty.`);
  }
  return value;
}

/** Checks a whole item and derives its type. Used for create and, after merging, for update. */
export function toRecord(input: ItemInput): ItemRecord {
  const category = requiredText(input.category, "Category");
  const stocktake_type = typeForCategory(category);
  const par_unit = optionalText(input.par_unit, "Par unit");
  if (par_unit !== null && stocktake_type !== "capital_linen") {
    throw new StockValidationError("Only Capital Linen has a par unit (bundles). Leave it empty for this category.");
  }
  if (input.active !== undefined && typeof input.active !== "boolean") {
    throw new StockValidationError("Active must be true or false.");
  }
  return {
    name: requiredText(input.name, "Name"), category, unit: optionalText(input.unit, "Unit"),
    par: parValue(input.par), par_unit, supplier: optionalText(input.supplier, "Supplier"),
    stocktake_type, active: input.active ?? true,
  };
}

type Row = Omit<StockItem, "active"> & { active: number | boolean };
export const STOCK_ITEM_COLUMNS = "id, name, category, unit, par, par_unit, supplier, stocktake_type, active";
const ITEM_BY_ID = `SELECT ${STOCK_ITEM_COLUMNS} FROM stock_items WHERE id = ?`;
const fromRow = (row: Row): StockItem => ({ ...row, active: Boolean(row.active) });

export async function listItems(db: ApplicationDatabase, filter: ItemFilter = {}): Promise<StockItem[]> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).listStockItems(filter);
  const where: string[] = [];
  const args: unknown[] = [];
  if (!filter.includeInactive) where.push("active = 1");
  if (filter.type) { where.push("stocktake_type = ?"); args.push(filter.type); }
  if (filter.category) { where.push("category = ?"); args.push(filter.category); }
  const rows = db.prepare(
    `SELECT ${STOCK_ITEM_COLUMNS} FROM stock_items ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY lower(category), lower(name), id`,
  ).all(...args) as Row[];
  return rows.map(fromRow);
}

export async function getItem(db: ApplicationDatabase, id: number): Promise<StockItem | undefined> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).getStockItem(id);
  const row = db.prepare(ITEM_BY_ID).get(id) as Row | undefined;
  return row && fromRow(row);
}

export async function createItem(db: ApplicationDatabase, input: ItemInput): Promise<StockItem> {
  const record = toRecord((input ?? {}) as ItemInput);
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).createStockItem(record);
  const result = db.prepare(
    `INSERT INTO stock_items (name, category, unit, par, par_unit, supplier, stocktake_type, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(record.name, record.category, record.unit, record.par, record.par_unit, record.supplier,
    record.stocktake_type, record.active ? 1 : 0);
  return (await getItem(db, Number(result.lastInsertRowid)))!;
}

function applyItemPatch(existing: StockItem, patch: ItemPatch): ItemRecord {
  const merged: ItemInput = { ...existing };
  for (const key of ["name", "category", "unit", "par", "par_unit", "supplier", "active"] as const) {
    if (patch && Object.hasOwn(patch, key)) Object.assign(merged, { [key]: patch[key] });
  }
  return toRecord(merged);
}

/** Merge and validate the patch against the current item under a write lock. */
export async function updateItem(db: ApplicationDatabase, id: number, patch: ItemPatch): Promise<StockItem | undefined> {
  if (db instanceof PostgresDatabase) return db.transaction(async () => {
    const repository = new PostgresRepository(db);
    const existing = await repository.getStockItem(id, { lockForUpdate: true });
    return existing && repository.updateStockItem(id, applyItemPatch(existing, patch));
  });
  return db.transaction(() => {
    const existing = db.prepare(ITEM_BY_ID).get(id) as Row | undefined;
    if (!existing) return undefined;
    const record = applyItemPatch(fromRow(existing), patch);
    const row = db.prepare(
      `UPDATE stock_items SET name = ?, category = ?, unit = ?, par = ?, par_unit = ?, supplier = ?,
         stocktake_type = ?, active = ? WHERE id = ? RETURNING ${STOCK_ITEM_COLUMNS}`,
    ).get(record.name, record.category, record.unit, record.par, record.par_unit, record.supplier,
      record.stocktake_type, record.active ? 1 : 0, id) as Row;
    return fromRow(row);
  }).immediate();
}
