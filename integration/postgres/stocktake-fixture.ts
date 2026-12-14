import type { PostgresDatabase } from "../../src/db/postgres.ts";

// The ten tables this feature owns, child-first is irrelevant for a single
// TRUNCATE statement: they only reference each other and users.
export const STOCKTAKE_TABLES = [
  "stocktake_suppliers", "stocktake_categories", "stocktake_settings", "stocktake_items",
  "stocktake_counts", "stocktake_count_lines", "stocktake_requests", "stocktake_request_lines",
  "stocktake_events", "stocktake_images",
];

const SEQUENCES = ["staycrew.stocktake_po_number_seq", "staycrew.stocktake_count_line_revision_seq"];
const USER_PREFIX = "stocktake-user-";

export type Row = Record<string, unknown>;

const id = (row: Row): number => Number(row.id);

// A separate namespace (2030) from the dates tests spell out by hand, so a
// generated date can never collide with an explicit one.
function generatedDate(offset: number): string {
  return new Date(Date.UTC(2030, 0, 1 + offset)).toISOString().slice(0, 10);
}

// Shared helpers for the Stocktake schema tests. Every default is a legal row,
// so a test only states the field that breaks its rule. Users are named with a
// prefix so reset() can remove them without touching other suites.
export function createStocktakeFixture(owner: PostgresDatabase) {
  let counter = 0;
  let dateCounter = 0;
  const tag = () => ++counter;
  const nextDate = () => generatedDate(dateCounter++);

  async function insert(table: string, values: Row): Promise<Row> {
    const columns = Object.keys(values);
    const placeholders = columns.map((_, index) => `$${index + 1}`);
    const rows = (await owner.query(
      `INSERT INTO staycrew.${table} (${columns.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING *`,
      columns.map((column) => values[column]),
    )).rows;
    return rows[0] as Row;
  }

  async function user(role = "storekeeper"): Promise<number> {
    return id(await insert("users", {
      username: `${USER_PREFIX}${tag()}`, password_hash: "fixture-only", role,
    }));
  }

  async function category(values: Row = {}): Promise<number> {
    const n = tag();
    return id(await insert("stocktake_categories", { name: `Category ${n}`, ...values }));
  }

  async function supplier(values: Row = {}): Promise<number> {
    const n = tag();
    return id(await insert("stocktake_suppliers", {
      code: `SUP-${n}`, name: `Supplier ${n}`, order_days: [1], ...values,
    }));
  }

  async function settings(values: Row = {}): Promise<Row> {
    return insert("stocktake_settings", {
      id: 1, updated_by: await user("admin"), ...values,
    });
  }

  async function item(values: Row = {}): Promise<number> {
    const n = tag();
    return id(await insert("stocktake_items", {
      import_key: `ITEM-${n}`,
      name: `Item ${n}`,
      category_id: values.category_id ?? await category(),
      count_unit: "each",
      count_frequency: "weekly",
      ...values,
    }));
  }

  // Submitted by default: only one count may be open at a time, and most tests
  // need more than one count to exist.
  async function count(values: Row = {}): Promise<number> {
    return id(await insert("stocktake_counts", {
      count_date: nextDate(),
      kind: "regular",
      status: "submitted",
      started_by: values.started_by ?? await user(),
      ...values,
    }));
  }

  async function countLine(countId: number, itemId: number, values: Row = {}): Promise<Row> {
    return insert("stocktake_count_lines", {
      count_id: countId, item_id: itemId, due_reason: "scheduled", ...values,
    });
  }

  async function request(values: Row = {}): Promise<number> {
    const supplierId = values.supplier_id === undefined ? null : values.supplier_id;
    const poNumber = supplierId === null
      ? null
      : (await owner.query("SELECT 'PO-' || lpad(nextval('staycrew.stocktake_po_number_seq')::text, 4, '0') AS value")).rows[0].value;
    return id(await insert("stocktake_requests", {
      supplier_id: supplierId,
      po_number: poNumber,
      count_id: values.count_id ?? await count(),
      ...values,
    }));
  }

  async function requestLine(requestId: number, itemId: number, values: Row = {}): Promise<number> {
    return id(await insert("stocktake_request_lines", {
      request_id: requestId,
      item_id: itemId,
      requested: 5,
      name: `Item ${itemId}`,
      count_unit: "each",
      source_count_id: values.source_count_id ?? await count(),
      shelf: 0, storage: 0, incoming: 0,
      par: 5, high_to_pct: 15, cover_pct: 0, effective_par: 6,
      ...values,
    }));
  }

  async function image(values: Row = {}): Promise<number> {
    const kind = values.kind ?? "count_area";
    return id(await insert("stocktake_images", {
      kind,
      count_id: kind === "count_area" ? values.count_id ?? await count() : null,
      area: kind === "count_area" ? values.area ?? "right_shelf" : null,
      item_id: kind === "item_photo" ? values.item_id ?? await item() : null,
      object_key: `stocktake-${tag()}.jpg`,
      bytes: 1024,
      created_by: await user(),
      ...values,
    }));
  }

  async function event(values: Row = {}): Promise<number> {
    return id(await insert("stocktake_events", {
      via: "system", action: "fixture", entity_type: "count", entity_id: 1, ...values,
    }));
  }

  async function reset(): Promise<void> {
    await owner.query(`TRUNCATE ${STOCKTAKE_TABLES.map((table) => `staycrew.${table}`).join(", ")} RESTART IDENTITY`);
    await owner.query("DELETE FROM staycrew.users WHERE username LIKE $1", [`${USER_PREFIX}%`]);
    for (const sequence of SEQUENCES) await owner.query(`ALTER SEQUENCE ${sequence} RESTART WITH 1`);
    counter = 0;
    dateCounter = 0;
  }

  return {
    insert, user, category, supplier, settings, item, count, nextDate,
    countLine, request, requestLine, image, event, reset,
  };
}

export type StocktakeFixture = ReturnType<typeof createStocktakeFixture>;
