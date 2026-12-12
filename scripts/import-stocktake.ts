// Private Stocktake Catalogue importer (task T10, design §9). The two source
// files are passed explicitly. Only IMPORT_DATABASE_URL supplies the
// connection, matching scripts/import-sqlite-postgres.ts. All rows are
// validated before one transaction inserts the missing records; existing rows
// are never updated, so Admin edits survive a repeat run.
//
// The owner supplied the exact source headers on 13 December 2026. Items use
// item_id, item_name, category, count_unit, par_level, supplier_id,
// purchase_price, order_pack_size, is_active, supplier_reference,
// count_frequency and notes. Suppliers use supplier_id, supplier_name,
// contact_email, contact_phone and website_url. The supplier_id values are the
// stable import codes and also the cross-file reference from each item, so an
// item supplier_id resolves only through the suppliers file ID and never falls
// back to a display name. The legacy names kept as aliases serve the earlier
// synthetic fixtures and retain name lookup. Extra columns (including
// order_pack_size) are ignored. Reports carry only aggregate totals, row
// locations and field names, never private values.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { withStocktakeTransaction } from "../src/features/stocktake/transaction.ts";
import type { Frequency } from "../src/features/stocktake/types.ts";

export class StocktakeImportError extends Error {
  constructor(location: string, message: string) {
    super(`${location}: ${message}`);
    this.name = "StocktakeImportError";
  }
}

export type ParsedSupplier = {
  code: string;
  name: string;
  email: string | null;
  phone: string | null;
  website_url: string | null;
};

export type ParsedItem = {
  importKey: string;
  name: string;
  category: string;
  countUnit: string;
  par: number | null;
  /** Resolved supplier code from the suppliers file, or null. */
  supplierCode: string | null;
  purchasePrice: number | null;
  supplierReference: string | null;
  notes: string | null;
  countFrequency: Frequency;
  /** False keeps an inactive source row inactive instead of forcing it active. */
  active: boolean;
};

export type ParsedCatalogue = {
  suppliers: ParsedSupplier[];
  items: ParsedItem[];
  /** 1-based source row for each item key, used only for safe error locations. */
  itemRows: Map<string, number>;
};

export type ImportSummary = {
  dry_run: boolean;
  suppliers: { total: number; existing: number; created: number };
  categories: { total: number; existing: number; created: number };
  items: {
    total: number;
    existing: number;
    created: number;
    without_supplier: number;
    without_par: number;
    without_price: number;
  };
};

/** RFC 4180 parsing: quoted fields, escaped quotes and newlines inside a
 * quoted field. A leading BOM is ignored. An optional source name (for example
 * "items") adds safe file and row context without printing cell values. */
export function parseCsv(text: string, source?: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let afterClosingQuote = false;
  let rowNumber = 1;
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const malformed = (message: string): never => {
    throw new StocktakeImportError(
      source === undefined ? "csv" : `${source} row ${rowNumber}`,
      message,
    );
  };

  while (index < text.length) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        afterClosingQuote = true;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }
    if (afterClosingQuote) {
      if (char === ",") {
        row.push(field);
        field = "";
        afterClosingQuote = false;
        index += 1;
        continue;
      }
      if (char === "\r" || char === "\n") {
        if (char === "\r" && text[index + 1] === "\n") index += 1;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
        afterClosingQuote = false;
        rowNumber += 1;
        index += 1;
        continue;
      }
      return malformed("characters after a closing quote");
    }
    if (char === '"') {
      if (field !== "") return malformed("quote character in an unquoted field");
      inQuotes = true;
      index += 1;
      continue;
    }
    if (char === ",") {
      row.push(field);
      field = "";
      index += 1;
      continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      rowNumber += 1;
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }
  if (inQuotes) malformed("unterminated quoted field");
  if (field !== "" || row.length > 0 || afterClosingQuote) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

type ColumnMap = Record<string, number>;

function buildColumns(
  header: string[],
  required: Record<string, readonly string[]>,
  optional: Record<string, readonly string[]>,
): ColumnMap {
  const normalized = header.map((cell) => cell.trim().toLowerCase());
  const columns: ColumnMap = {};
  for (const [key, aliases] of Object.entries({ ...optional, ...required })) {
    const found = aliases.map((alias) => normalized.indexOf(alias)).find((value) => value >= 0);
    if (found !== undefined) columns[key] = found;
  }
  for (const [key, aliases] of Object.entries(required)) {
    if (columns[key] === undefined) {
      throw new StocktakeImportError("header", `missing required column "${aliases[0]}"`);
    }
  }
  return columns;
}

function cell(row: string[], columns: ColumnMap, key: string): string {
  const index = columns[key];
  return index === undefined ? "" : (row[index] ?? "");
}

/** The normalized header cell that supplied a mapped field, so callers can
 * apply stricter rules to the owner's exact `supplier_id` column. */
function columnHeader(header: string[], columns: ColumnMap, key: string): string | null {
  const index = columns[key];
  return index === undefined ? null : (header[index] ?? "").trim().toLowerCase();
}

function blankRow(row: string[]): boolean {
  return row.every((value) => value.trim() === "");
}

function nullableText(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}

function nullableInteger(value: string, location: string, field: string, max: number): number | null {
  const text = value.trim();
  if (text === "") return null;
  if (!/^\d+$/.test(text)) {
    throw new StocktakeImportError(location, `${field} must be a whole number from 0 to ${max}`);
  }
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < 0 || number > max) {
    throw new StocktakeImportError(location, `${field} must be a whole number from 0 to ${max}`);
  }
  return number;
}

function nullablePrice(value: string, location: string): number | null {
  const text = value.trim();
  if (text === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw new StocktakeImportError(location, "purchase_price must be a nonnegative number with at most two decimals");
  }
  const number = Number(text);
  if (!Number.isFinite(number) || number < 0 || number > 9_999_999_999.99) {
    throw new StocktakeImportError(location, "purchase_price is outside the supported range");
  }
  return number;
}

const TRUE_ENCODINGS = new Set(["true", "1", "yes", "t", "y"]);
const FALSE_ENCODINGS = new Set(["false", "0", "no", "f", "n"]);

/** Explicit encodings only. A blank cell, or a file without the is_active
 * column, keeps the source default of active. The invalid value itself never
 * appears in the error. */
function parseActive(value: string, location: string): boolean {
  const text = value.trim().toLowerCase();
  if (text === "") return true;
  if (TRUE_ENCODINGS.has(text)) return true;
  if (FALSE_ENCODINGS.has(text)) return false;
  throw new StocktakeImportError(
    location,
    "is_active must be true, false, 1, 0, yes, no, t, f, y or n",
  );
}

const FREQUENCIES = new Set<Frequency>(["daily", "twice_weekly", "weekly", "monthly"]);

const ITEM_REQUIRED = {
  item_id: ["item_id", "import_key"],
  name: ["item_name", "name"],
  category: ["category", "category_name"],
  count_unit: ["count_unit", "unit"],
  par: ["par_level", "par"],
  supplier: ["supplier_id", "supplier", "supplier_code", "supplier_name"],
  purchase_price: ["purchase_price", "price"],
  count_frequency: ["count_frequency", "frequency"],
} as const;

const ITEM_OPTIONAL = {
  is_active: ["is_active"],
  supplier_reference: ["supplier_reference", "supplier_ref"],
  notes: ["notes"],
} as const;

const SUPPLIER_REQUIRED = {
  code: ["supplier_id", "code", "supplier_code"],
  name: ["supplier_name", "name"],
} as const;

const SUPPLIER_OPTIONAL = {
  email: ["contact_email", "email"],
  phone: ["contact_phone", "phone"],
  website_url: ["website_url", "website"],
} as const;

/** Validates every supplier and item row before anything is written. Rows are
 * matched to suppliers by code first and then by name, except under the owner's
 * `supplier_id` header, which matches only the suppliers file source ID. */
export function parseCatalogueInput(itemsCsv: string, suppliersCsv: string): ParsedCatalogue {
  const supplierRows = parseCsv(suppliersCsv, "suppliers");
  if (supplierRows.length === 0) throw new StocktakeImportError("suppliers", "the file is empty");
  const supplierColumns = buildColumns(supplierRows[0], SUPPLIER_REQUIRED, SUPPLIER_OPTIONAL);

  const suppliers: ParsedSupplier[] = [];
  const byCode = new Map<string, ParsedSupplier>();
  const byName = new Map<string, ParsedSupplier>();
  for (let index = 1; index < supplierRows.length; index++) {
    const row = supplierRows[index];
    if (blankRow(row)) continue;
    const location = `suppliers row ${index + 1}`;
    const code = cell(row, supplierColumns, "code").trim();
    const name = cell(row, supplierColumns, "name").trim();
    if (!code) throw new StocktakeImportError(location, "code must not be blank");
    if (!name) throw new StocktakeImportError(location, "name must not be blank");
    if (byCode.has(code)) throw new StocktakeImportError(location, "code repeats an earlier row");
    if (byName.has(name.toLowerCase())) throw new StocktakeImportError(location, "name repeats an earlier row");
    const supplier: ParsedSupplier = {
      code,
      name,
      email: nullableText(cell(row, supplierColumns, "email")),
      phone: nullableText(cell(row, supplierColumns, "phone")),
      website_url: nullableText(cell(row, supplierColumns, "website_url")),
    };
    suppliers.push(supplier);
    byCode.set(code, supplier);
    byName.set(name.toLowerCase(), supplier);
  }

  const itemRows = parseCsv(itemsCsv, "items");
  if (itemRows.length === 0) throw new StocktakeImportError("items", "the file is empty");
  const itemColumns = buildColumns(itemRows[0], ITEM_REQUIRED, ITEM_OPTIONAL);
  // The confirmed owner layout names the reference `supplier_id`; there the
  // value must be the suppliers file's stable source ID. Legacy generic and
  // name headers keep the display-name fallback for existing fixtures.
  const supplierColumnIsSourceId = columnHeader(itemRows[0], itemColumns, "supplier") === "supplier_id";

  const items: ParsedItem[] = [];
  const itemKeys = new Set<string>();
  const activeItemNames = new Set<string>();
  const itemRowsByKey = new Map<string, number>();
  for (let index = 1; index < itemRows.length; index++) {
    const row = itemRows[index];
    if (blankRow(row)) continue;
    const location = `items row ${index + 1}`;
    const importKey = cell(row, itemColumns, "item_id").trim();
    const name = cell(row, itemColumns, "name").trim();
    const category = cell(row, itemColumns, "category").trim();
    const countUnit = cell(row, itemColumns, "count_unit").trim();
    if (!importKey) throw new StocktakeImportError(location, "item_id must not be blank");
    if (!name) throw new StocktakeImportError(location, "name must not be blank");
    if (!category) throw new StocktakeImportError(location, "category must not be blank");
    if (!countUnit) throw new StocktakeImportError(location, "count_unit must not be blank");
    if (itemKeys.has(importKey)) throw new StocktakeImportError(location, "item_id repeats an earlier row");
    const active = parseActive(cell(row, itemColumns, "is_active"), location);
    // The database partial unique index only covers active names, so an
    // inactive row may reuse a name that is already present.
    if (active && activeItemNames.has(name.toLowerCase())) {
      throw new StocktakeImportError(location, "name repeats an earlier row");
    }

    const rawSupplier = cell(row, itemColumns, "supplier").trim();
    let supplierCode: string | null = null;
    if (rawSupplier !== "") {
      const supplier = byCode.get(rawSupplier)
        ?? (supplierColumnIsSourceId ? undefined : byName.get(rawSupplier.toLowerCase()));
      if (!supplier) throw new StocktakeImportError(location, "supplier does not match the suppliers file");
      supplierCode = supplier.code;
    }

    const frequency = cell(row, itemColumns, "count_frequency").trim().toLowerCase();
    if (!FREQUENCIES.has(frequency as Frequency)) {
      throw new StocktakeImportError(location, "count_frequency must be daily, twice_weekly, weekly or monthly");
    }

    const item: ParsedItem = {
      importKey,
      name,
      category,
      countUnit,
      par: nullableInteger(cell(row, itemColumns, "par"), location, "par", 99_999),
      supplierCode,
      purchasePrice: nullablePrice(cell(row, itemColumns, "purchase_price"), location),
      supplierReference: nullableText(cell(row, itemColumns, "supplier_reference")),
      notes: nullableText(cell(row, itemColumns, "notes")),
      countFrequency: frequency as Frequency,
      active,
    };
    items.push(item);
    itemKeys.add(importKey);
    if (active) activeItemNames.add(name.toLowerCase());
    itemRowsByKey.set(importKey, index + 1);
  }

  return { suppliers, items, itemRows: itemRowsByKey };
}

type QueryFn = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

type Existing = {
  supplierIds: Map<string, number>;
  categoryIds: Map<string, number>;
  itemKeys: Set<string>;
  activeItemNames: Set<string>;
};

/** Runs one query at a time so the same PoolClient is never asked to execute
 * concurrent statements inside the advisory-lock transaction. */
async function readExisting(query: QueryFn): Promise<Existing> {
  const suppliers = await query("SELECT id, code FROM staycrew.stocktake_suppliers");
  const categories = await query("SELECT id, name FROM staycrew.stocktake_categories");
  const items = await query("SELECT import_key, name, active FROM staycrew.stocktake_items");
  return {
    supplierIds: new Map(suppliers.rows.map((row) => [String(row.code), Number(row.id)])),
    categoryIds: new Map(categories.rows.map((row) => [String(row.name), Number(row.id)])),
    itemKeys: new Set(items.rows.map((row) => String(row.import_key))),
    activeItemNames: new Set(items.rows
      .filter((row) => row.active === true)
      .map((row) => String(row.name).trim().toLowerCase())),
  };
}

type ImportPlan = {
  missingSuppliers: ParsedSupplier[];
  missingCategories: string[];
  missingItems: ParsedItem[];
};

function planImport(parsed: ParsedCatalogue, existing: Existing): ImportPlan {
  const missingSuppliers = parsed.suppliers.filter((supplier) => !existing.supplierIds.has(supplier.code));
  const missingItems = parsed.items.filter((item) => !existing.itemKeys.has(item.importKey));
  const neededCategories = new Set(missingItems.map((item) => item.category));
  const missingCategories = [...neededCategories].filter((category) => !existing.categoryIds.has(category));
  return { missingSuppliers, missingCategories, missingItems };
}

/** Mirrors the partial unique index on active item names, which the insert
 * plan cannot detect from import keys alone. Only an incoming active row can
 * conflict; an inactive row is legal against the same name. The dry run must
 * fail for the same rows the real transaction would reject, without attempting
 * an insert. */
function activeNameConflict(parsed: ParsedCatalogue, existing: Existing): ParsedItem | undefined {
  return parsed.items.find((item) =>
    item.active
    && !existing.itemKeys.has(item.importKey)
    && existing.activeItemNames.has(item.name.trim().toLowerCase()));
}

function isCapitalLinen(supplier: ParsedSupplier): boolean {
  const code = supplier.code.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return supplier.name.trim().toLowerCase() === "capital linen" || code === "capital-linen";
}

/** Capital Linen orders every day with Thursday weekend cover; every other
 * supplier orders Monday and Thursday with no cover (design §9). */
function supplierSchedule(supplier: ParsedSupplier): {
  order_days: number[];
  cover_day: number | null;
  cover_pct: number;
} {
  return isCapitalLinen(supplier)
    ? { order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 10 }
    : { order_days: [1, 4], cover_day: null, cover_pct: 0 };
}

function summarise(parsed: ParsedCatalogue, existing: Existing, plan: ImportPlan, dryRun: boolean): ImportSummary {
  const categories = [...new Set(parsed.items.map((item) => item.category))];
  return {
    dry_run: dryRun,
    suppliers: {
      total: parsed.suppliers.length,
      existing: parsed.suppliers.length - plan.missingSuppliers.length,
      created: plan.missingSuppliers.length,
    },
    categories: {
      total: categories.length,
      existing: categories.filter((category) => existing.categoryIds.has(category)).length,
      created: plan.missingCategories.length,
    },
    items: {
      total: parsed.items.length,
      existing: parsed.items.length - plan.missingItems.length,
      created: plan.missingItems.length,
      without_supplier: parsed.items.filter((item) => item.supplierCode === null).length,
      without_par: parsed.items.filter((item) => item.par === null).length,
      without_price: parsed.items.filter((item) => item.purchasePrice === null).length,
    },
  };
}

/** Reads and validates both files, then either reports the plan (`dryRun`) or
 * inserts every missing record in one transaction. Existing rows are never
 * changed, so an Admin edit survives a repeat import. */
export async function importStocktakeCatalogue(options: {
  items: string;
  suppliers: string;
  target: PostgresDatabase;
  dryRun?: boolean;
}): Promise<ImportSummary> {
  const [itemsCsv, suppliersCsv] = await Promise.all([
    readFile(options.items, "utf8"),
    readFile(options.suppliers, "utf8"),
  ]);
  const parsed = parseCatalogueInput(itemsCsv, suppliersCsv);

  if (options.dryRun) {
    const query: QueryFn = async (sql, params = []) => options.target.query(sql, params);
    const existing = await readExisting(query);
    const conflict = activeNameConflict(parsed, existing);
    if (conflict) {
      throw new StocktakeImportError(
        `items row ${parsed.itemRows.get(conflict.importKey) ?? "?"}`,
        "name conflicts with an existing active item",
      );
    }
    return summarise(parsed, existing, planImport(parsed, existing), true);
  }

  try {
    return await withStocktakeTransaction(options.target, async (client) => {
      const query: QueryFn = async (sql, params = []) => client.query(sql, params);
      const existing = await readExisting(query);
      const plan = planImport(parsed, existing);
      // Separate lookup maps keep `existing` as the pre-insert snapshot that
      // the summary reports.
      const supplierIds = new Map(existing.supplierIds);
      const categoryIds = new Map(existing.categoryIds);

      for (const supplier of plan.missingSuppliers) {
        const schedule = supplierSchedule(supplier);
        const inserted = (await client.query<{ id: number }>(
          `INSERT INTO staycrew.stocktake_suppliers
             (code, name, email, phone, website_url, order_days, cover_day, cover_pct, active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
           RETURNING id`,
          [supplier.code, supplier.name, supplier.email, supplier.phone, supplier.website_url,
            schedule.order_days, schedule.cover_day, schedule.cover_pct],
        )).rows[0];
        supplierIds.set(supplier.code, Number(inserted.id));
      }

      for (const category of plan.missingCategories) {
        const inserted = (await client.query<{ id: number }>(
          "INSERT INTO staycrew.stocktake_categories (name) VALUES ($1) RETURNING id", [category],
        )).rows[0];
        categoryIds.set(category, Number(inserted.id));
      }

      for (const item of plan.missingItems) {
        const supplierId = item.supplierCode === null ? null : supplierIds.get(item.supplierCode);
        if (item.supplierCode !== null && supplierId === undefined) {
          throw new StocktakeImportError("items", "a supplier could not be resolved");
        }
        const categoryId = categoryIds.get(item.category);
        if (categoryId === undefined) {
          throw new StocktakeImportError("items", "a category could not be resolved");
        }
        await client.query(
          `INSERT INTO staycrew.stocktake_items
             (import_key, name, category_id, count_unit, par, supplier_id, purchase_price,
              supplier_reference, notes, count_frequency, high_to_pct, active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 15, $11)`,
          [item.importKey, item.name, categoryId, item.countUnit, item.par, supplierId ?? null,
            item.purchasePrice, item.supplierReference, item.notes, item.countFrequency, item.active],
        );
      }

      return summarise(parsed, existing, plan, false);
    });
  } catch (error) {
    if (error instanceof StocktakeImportError) throw error;
    if (typeof error === "object" && error !== null && "code" in error) {
      throw new StocktakeImportError(
        "database",
        "the transaction was rolled back because a row conflicts with existing data. No rows were written",
      );
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      items: { type: "string" },
      suppliers: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  if (!values.items || !values.suppliers) {
    throw new Error("Usage: node scripts/import-stocktake.ts --items <path> --suppliers <path> [--dry-run]");
  }
  // Deliberately separate from the runtime DATABASE_URL; this import needs the
  // owner connection. Never print the URL or its contents.
  const url = process.env.IMPORT_DATABASE_URL;
  if (!url) throw new Error("Configure IMPORT_DATABASE_URL privately before import");
  const target = new PostgresDatabase(url);
  try {
    const summary = await importStocktakeCatalogue({
      items: values.items,
      suppliers: values.suppliers,
      target,
      dryRun: values["dry-run"],
    });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await target.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    const safe = error instanceof StocktakeImportError ||
      (error instanceof Error && (error.message.startsWith("Usage:") || error.message.startsWith("Configure IMPORT_DATABASE_URL")));
    console.error(safe && error instanceof Error
      ? error.message
      : "Stocktake import failed. No rows were written. Check the database connection and the validation report.");
    process.exitCode = 1;
  });
}
