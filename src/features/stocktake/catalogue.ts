// Catalogue business operations (task T08). Handlers only validate and
// translate; these functions own the rules from design §5–§6 and contracts §3.1.
// Every mutation runs under the shared Stocktake advisory lock, writes one
// permanent event in the same transaction and emits the matching audit line
// after commit. Catalogue edits never rewrite request or count snapshots.

import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { actorLabel, audit } from "../../audit.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { StocktakeError } from "./errors.ts";
import { changeDetail, recordEvent } from "./events.ts";
import { stocktakeDate } from "./schedule.ts";
import { withStocktakeTransaction } from "./transaction.ts";
import {
  authorizeActor,
  type Category,
  type CatalogueResponse,
  type CategoryInput,
  type Frequency,
  type HighTo,
  type HighToInput,
  type Item,
  type ItemInput,
  type StocktakeActor,
  type Supplier,
  type SupplierInput,
} from "./types.ts";

type ItemRow = {
  id: number;
  import_key: string;
  name: string;
  category_id: number;
  count_unit: string;
  par: number | null;
  supplier_id: number | null;
  purchase_price: number | null;
  supplier_reference: string | null;
  notes: string | null;
  count_frequency: Frequency;
  high_to_pct: number;
  active: boolean;
  follow_up_since: string | null;
  image_id: number | null;
};

type SupplierRow = {
  id: number;
  code: string;
  name: string;
  email: string | null;
  phone: string | null;
  website_url: string | null;
  order_days: number[];
  cover_day: number | null;
  cover_pct: number;
  active: boolean;
};

type CategoryRow = { id: number; name: string };
type SettingsRow = { high_to_on: boolean; high_to_since: string | null };

function toItem(row: ItemRow): Item {
  return {
    id: Number(row.id),
    name: row.name,
    category_id: Number(row.category_id),
    count_unit: row.count_unit,
    par: row.par === null ? null : Number(row.par),
    supplier_id: row.supplier_id === null ? null : Number(row.supplier_id),
    purchase_price: row.purchase_price === null ? null : Number(row.purchase_price),
    supplier_reference: row.supplier_reference,
    notes: row.notes,
    count_frequency: row.count_frequency,
    high_to_pct: Number(row.high_to_pct),
    active: row.active,
    image_id: row.image_id === null ? null : Number(row.image_id),
  };
}

function toSupplier(row: SupplierRow): Supplier {
  return {
    id: Number(row.id),
    code: row.code,
    name: row.name,
    email: row.email,
    phone: row.phone,
    website_url: row.website_url,
    order_days: row.order_days.map(Number),
    cover_day: row.cover_day === null ? null : Number(row.cover_day),
    cover_pct: Number(row.cover_pct),
    active: row.active,
  };
}

function toCategory(row: CategoryRow): Category {
  return { id: Number(row.id), name: row.name };
}

/** The server creates a stable code from the name and never changes it
 * (contracts.md §3.1). Letters and digits are kept; every other run becomes a
 * single hyphen. */
export function supplierCode(name: string): string {
  const code = name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return code || "SUPPLIER";
}

/** Field-by-field comparison for the permanent event's old/new values. */
function changedFields(
  oldValues: Record<string, unknown>,
  newValues: Record<string, unknown>,
): { old: Record<string, unknown>; new: Record<string, unknown> } {
  const oldChanged: Record<string, unknown> = {};
  const newChanged: Record<string, unknown> = {};
  for (const key of Object.keys(newValues)) {
    if (JSON.stringify(oldValues[key]) !== JSON.stringify(newValues[key])) {
      oldChanged[key] = oldValues[key];
      newChanged[key] = newValues[key];
    }
  }
  return { old: oldChanged, new: newChanged };
}

/** Audit lines carry who and what, never a password or hash (T09). */
async function writeAudit(
  db: PostgresDatabase,
  actor: StocktakeActor,
  action: string,
  detail: string,
): Promise<void> {
  if (actor.userId === null) return;
  const label = await actorLabel(db, actor.userId);
  audit({
    ...label,
    via: actor.via === "slack" ? "slack" : "web",
    action,
    outcome: "ok",
    detail,
  });
}

async function requireCategory(client: PoolClient, categoryId: number): Promise<void> {
  const row = (await client.query("SELECT id FROM staycrew.stocktake_categories WHERE id = $1", [categoryId])).rows[0];
  if (!row) throw new StocktakeError("not_found");
}

async function supplierActive(client: PoolClient, supplierId: number): Promise<boolean> {
  const row = (await client.query<{ active: boolean }>(
    "SELECT active FROM staycrew.stocktake_suppliers WHERE id = $1", [supplierId],
  )).rows[0];
  if (!row) throw new StocktakeError("not_found");
  return row.active;
}

async function assertActiveNameFree(client: PoolClient, name: string, excludeId: number | null): Promise<void> {
  const row = (await client.query(
    `SELECT id FROM staycrew.stocktake_items
     WHERE active AND lower(btrim(name)) = lower(btrim($1)) AND id <> COALESCE($2::bigint, -1)`,
    [name, excludeId],
  )).rows[0];
  if (row) throw new StocktakeError("name_taken");
}

/** Marks an item for follow-up only when it already has a pending line. */
async function markItemFollowUp(client: PoolClient, itemId: number, date: string): Promise<void> {
  await client.query(
    `UPDATE staycrew.stocktake_items i SET follow_up_since = $2
     WHERE i.id = $1 AND EXISTS (
       SELECT 1 FROM staycrew.stocktake_request_lines rl
       JOIN staycrew.stocktake_requests r ON r.id = rl.request_id
       WHERE rl.item_id = i.id AND r.status = 'pending'
     )`,
    [itemId, date],
  );
}

async function markSupplierItemsFollowUp(client: PoolClient, supplierId: number, date: string): Promise<void> {
  await client.query(
    `UPDATE staycrew.stocktake_items i SET follow_up_since = $2
     WHERE i.supplier_id = $1 AND EXISTS (
       SELECT 1 FROM staycrew.stocktake_request_lines rl
       JOIN staycrew.stocktake_requests r ON r.id = rl.request_id
       WHERE rl.item_id = i.id AND r.status = 'pending'
     )`,
    [supplierId, date],
  );
}

export async function listCatalogue(db: PostgresDatabase, actor: StocktakeActor): Promise<CatalogueResponse> {
  authorizeActor(actor, ["admin"]);
  const [items, suppliers, categories, settings, missing] = await Promise.all([
    db.query<ItemRow>("SELECT * FROM staycrew.stocktake_items ORDER BY lower(name), id"),
    db.query<SupplierRow>("SELECT * FROM staycrew.stocktake_suppliers ORDER BY lower(name), id"),
    db.query<CategoryRow>("SELECT id, name FROM staycrew.stocktake_categories ORDER BY lower(name), id"),
    db.query<SettingsRow>("SELECT high_to_on, high_to_since FROM staycrew.stocktake_settings WHERE id = 1"),
    db.query<{ par: number; supplier: number; price: number }>(
      `SELECT
         count(*) FILTER (WHERE par IS NULL) AS par,
         count(*) FILTER (WHERE supplier_id IS NULL) AS supplier,
         count(*) FILTER (WHERE purchase_price IS NULL) AS price
       FROM staycrew.stocktake_items
       WHERE active`,
    ),
  ]);
  const settingsRow = settings.rows[0];
  return {
    items: items.rows.map(toItem),
    suppliers: suppliers.rows.map(toSupplier),
    categories: categories.rows.map(toCategory),
    high_to: settingsRow
      ? { on: settingsRow.high_to_on, since: settingsRow.high_to_since }
      : { on: false, since: null },
    missing: {
      par: Number(missing.rows[0].par),
      supplier: Number(missing.rows[0].supplier),
      price: Number(missing.rows[0].price),
    },
  };
}

export async function createCategory(
  db: PostgresDatabase,
  input: CategoryInput,
  actor: StocktakeActor,
): Promise<Category> {
  authorizeActor(actor, ["admin"]);
  const name = input.name.trim();
  const category = await withStocktakeTransaction(db, async (client) => {
    const existing = (await client.query(
      "SELECT id FROM staycrew.stocktake_categories WHERE lower(btrim(name)) = lower(btrim($1))", [name],
    )).rows[0];
    if (existing) throw new StocktakeError("name_taken");
    const row = (await client.query<CategoryRow>(
      "INSERT INTO staycrew.stocktake_categories (name) VALUES ($1) RETURNING id, name", [name],
    )).rows[0];
    const saved = toCategory(row);
    await recordEvent(client, actor, {
      action: "create-category", entityType: "category", entityId: saved.id, detail: changeDetail(null, saved),
    });
    return saved;
  });
  await writeAudit(db, actor, "create-category", category.name);
  return category;
}

export async function updateCategory(
  db: PostgresDatabase,
  id: number,
  input: CategoryInput,
  actor: StocktakeActor,
): Promise<Category> {
  authorizeActor(actor, ["admin"]);
  const name = input.name.trim();
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const existing = (await client.query<CategoryRow>(
      "SELECT id, name FROM staycrew.stocktake_categories WHERE id = $1", [id],
    )).rows[0];
    if (!existing) throw new StocktakeError("not_found");
    if (existing.name === name) return { category: toCategory(existing), changed: false };
    const duplicate = (await client.query(
      "SELECT id FROM staycrew.stocktake_categories WHERE lower(btrim(name)) = lower(btrim($1)) AND id <> $2",
      [name, id],
    )).rows[0];
    if (duplicate) throw new StocktakeError("name_taken");
    const row = (await client.query<CategoryRow>(
      "UPDATE staycrew.stocktake_categories SET name = $2 WHERE id = $1 RETURNING id, name", [id, name],
    )).rows[0];
    const saved = toCategory(row);
    await recordEvent(client, actor, {
      action: "update-category",
      entityType: "category",
      entityId: saved.id,
      detail: changeDetail({ name: existing.name }, { name: saved.name }),
    });
    return { category: saved, changed: true };
  });
  if (outcome.changed) await writeAudit(db, actor, "update-category", outcome.category.name);
  return outcome.category;
}

export async function createSupplier(
  db: PostgresDatabase,
  input: SupplierInput,
  actor: StocktakeActor,
): Promise<Supplier> {
  authorizeActor(actor, ["admin"]);
  const name = input.name.trim();
  const code = supplierCode(name);
  const supplier = await withStocktakeTransaction(db, async (client) => {
    const duplicateName = (await client.query(
      "SELECT id FROM staycrew.stocktake_suppliers WHERE lower(btrim(name)) = lower(btrim($1))", [name],
    )).rows[0];
    if (duplicateName) throw new StocktakeError("name_taken");
    const duplicateCode = (await client.query(
      "SELECT id FROM staycrew.stocktake_suppliers WHERE code = $1", [code],
    )).rows[0];
    if (duplicateCode) throw new StocktakeError("name_taken");
    const row = (await client.query<SupplierRow>(
      `INSERT INTO staycrew.stocktake_suppliers
         (code, name, email, phone, website_url, order_days, cover_day, cover_pct, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [code, name, input.email, input.phone, input.website_url, input.order_days,
        input.cover_day, input.cover_pct, input.active],
    )).rows[0];
    const saved = toSupplier(row);
    await recordEvent(client, actor, {
      action: "create-supplier", entityType: "supplier", entityId: saved.id, detail: changeDetail(null, saved),
    });
    return saved;
  });
  await writeAudit(db, actor, "create-supplier", supplier.name);
  return supplier;
}

export async function updateSupplier(
  db: PostgresDatabase,
  id: number,
  input: SupplierInput,
  actor: StocktakeActor,
): Promise<Supplier> {
  authorizeActor(actor, ["admin"]);
  const name = input.name.trim();
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const existingRow = (await client.query<SupplierRow>(
      "SELECT * FROM staycrew.stocktake_suppliers WHERE id = $1", [id],
    )).rows[0];
    if (!existingRow) throw new StocktakeError("not_found");
    const existing = toSupplier(existingRow);
    const duplicate = (await client.query(
      "SELECT id FROM staycrew.stocktake_suppliers WHERE lower(btrim(name)) = lower(btrim($1)) AND id <> $2",
      [name, id],
    )).rows[0];
    if (duplicate) throw new StocktakeError("name_taken");

    const next = {
      name,
      email: input.email,
      phone: input.phone,
      website_url: input.website_url,
      order_days: input.order_days,
      cover_day: input.cover_day,
      cover_pct: input.cover_pct,
      active: input.active,
    };
    const changes = changedFields(
      {
        name: existing.name, email: existing.email, phone: existing.phone,
        website_url: existing.website_url, order_days: existing.order_days,
        cover_day: existing.cover_day, cover_pct: existing.cover_pct, active: existing.active,
      },
      next,
    );
    if (Object.keys(changes.old).length === 0) return { supplier: existing, changed: false };

    const row = (await client.query<SupplierRow>(
      `UPDATE staycrew.stocktake_suppliers
       SET name = $2, email = $3, phone = $4, website_url = $5, order_days = $6,
           cover_day = $7, cover_pct = $8, active = $9
       WHERE id = $1
       RETURNING *`,
      [id, name, input.email, input.phone, input.website_url, input.order_days,
        input.cover_day, input.cover_pct, input.active],
    )).rows[0];
    const saved = toSupplier(row);
    if (existing.active !== saved.active) {
      await markSupplierItemsFollowUp(client, id, stocktakeDate());
    }
    await recordEvent(client, actor, {
      action: "update-supplier", entityType: "supplier", entityId: id, detail: changeDetail(changes.old, changes.new),
    });
    return { supplier: saved, changed: true };
  });
  if (outcome.changed) await writeAudit(db, actor, "update-supplier", outcome.supplier.name);
  return outcome.supplier;
}

export async function createItem(
  db: PostgresDatabase,
  input: ItemInput,
  actor: StocktakeActor,
): Promise<Item> {
  authorizeActor(actor, ["admin"]);
  const name = input.name.trim();
  const item = await withStocktakeTransaction(db, async (client) => {
    await requireCategory(client, input.category_id);
    if (input.supplier_id !== null) await supplierActive(client, input.supplier_id);
    if (input.active) await assertActiveNameFree(client, name, null);
    const row = (await client.query<ItemRow>(
      `INSERT INTO staycrew.stocktake_items
         (import_key, name, category_id, count_unit, par, supplier_id, purchase_price,
          supplier_reference, notes, count_frequency, high_to_pct, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [`manual-${randomUUID()}`, name, input.category_id, input.count_unit, input.par,
        input.supplier_id, input.purchase_price, input.supplier_reference, input.notes,
        input.count_frequency, input.high_to_pct, input.active],
    )).rows[0];
    const saved = toItem(row);
    await recordEvent(client, actor, {
      action: "create-item", entityType: "item", entityId: saved.id, detail: changeDetail(null, saved),
    });
    return saved;
  });
  await writeAudit(db, actor, "create-item", item.name);
  return item;
}

export async function updateItem(
  db: PostgresDatabase,
  id: number,
  input: ItemInput,
  actor: StocktakeActor,
): Promise<Item> {
  authorizeActor(actor, ["admin"]);
  const name = input.name.trim();
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const existingRow = (await client.query<ItemRow>(
      "SELECT * FROM staycrew.stocktake_items WHERE id = $1", [id],
    )).rows[0];
    if (!existingRow) throw new StocktakeError("not_found");
    const existing = toItem(existingRow);
    await requireCategory(client, input.category_id);
    const oldSupplierActive = existing.supplier_id === null ? null : await supplierActive(client, existing.supplier_id);
    const newSupplierActive = input.supplier_id === null ? null : await supplierActive(client, input.supplier_id);
    if (input.active) await assertActiveNameFree(client, name, id);

    const oldValues = {
      name: existing.name,
      category_id: existing.category_id,
      count_unit: existing.count_unit,
      par: existing.par,
      supplier_id: existing.supplier_id,
      purchase_price: existing.purchase_price,
      supplier_reference: existing.supplier_reference,
      notes: existing.notes,
      count_frequency: existing.count_frequency,
      high_to_pct: existing.high_to_pct,
      active: existing.active,
    };
    const newValues = {
      name,
      category_id: input.category_id,
      count_unit: input.count_unit,
      par: input.par,
      supplier_id: input.supplier_id,
      purchase_price: input.purchase_price,
      supplier_reference: input.supplier_reference,
      notes: input.notes,
      count_frequency: input.count_frequency,
      high_to_pct: input.high_to_pct,
      active: input.active,
    };
    const changes = changedFields(oldValues, newValues);
    if (Object.keys(changes.old).length === 0) return { item: existing, changed: false };

    const row = (await client.query<ItemRow>(
      `UPDATE staycrew.stocktake_items
       SET name = $2, category_id = $3, count_unit = $4, par = $5, supplier_id = $6,
           purchase_price = $7, supplier_reference = $8, notes = $9, count_frequency = $10,
           high_to_pct = $11, active = $12
       WHERE id = $1
       RETURNING *`,
      [id, name, input.category_id, input.count_unit, input.par, input.supplier_id,
        input.purchase_price, input.supplier_reference, input.notes, input.count_frequency,
        input.high_to_pct, input.active],
    )).rows[0];
    const saved = toItem(row);

    // A deactivated item leaves the open count; submitted history is untouched
    // (design §10).
    if (!saved.active) {
      await client.query(
        `DELETE FROM staycrew.stocktake_count_lines
         WHERE item_id = $1
           AND count_id IN (SELECT id FROM staycrew.stocktake_counts WHERE status = 'open')`,
        [id],
      );
    }

    // An effective-supplier change marks a pending item for follow-up; the
    // pending line itself is never moved here (design §6).
    const oldEffective = oldValues.supplier_id !== null && oldSupplierActive ? oldValues.supplier_id : null;
    const newEffective = newValues.supplier_id !== null && newSupplierActive ? newValues.supplier_id : null;
    if (oldEffective !== newEffective) {
      await markItemFollowUp(client, id, stocktakeDate());
    }

    await recordEvent(client, actor, {
      action: "update-item", entityType: "item", entityId: id, detail: changeDetail(changes.old, changes.new),
    });
    return { item: saved, changed: true };
  });
  if (outcome.changed) await writeAudit(db, actor, "update-item", outcome.item.name);
  return outcome.item;
}

export async function setHighTo(
  db: PostgresDatabase,
  input: HighToInput,
  actor: StocktakeActor,
): Promise<HighTo> {
  authorizeActor(actor, ["admin"]);
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const existing = (await client.query<SettingsRow>(
      "SELECT high_to_on, high_to_since FROM staycrew.stocktake_settings WHERE id = 1 FOR UPDATE",
    )).rows[0];
    const current: HighTo = existing
      ? { on: existing.high_to_on, since: existing.high_to_since }
      : { on: false, since: null };

    // Repeating a successful switch changes nothing (NFR-03).
    if (input.on === current.on && (!input.on || current.since !== null)) {
      return { highTo: current, changed: false };
    }

    const row = (await client.query<SettingsRow>(
      `INSERT INTO staycrew.stocktake_settings
         (id, high_to_on, high_to_since, updated_by, updated_at)
       VALUES (1, $1::boolean, CASE WHEN $1::boolean THEN clock_timestamp() ELSE NULL END,
               $2::bigint, clock_timestamp())
       ON CONFLICT (id) DO UPDATE SET
         high_to_on = EXCLUDED.high_to_on,
         high_to_since = EXCLUDED.high_to_since,
         updated_by = EXCLUDED.updated_by,
         updated_at = EXCLUDED.updated_at
       RETURNING high_to_on, high_to_since`,
      [input.on, actor.userId],
    )).rows[0];
    const saved: HighTo = { on: row.high_to_on, since: row.high_to_since };
    await recordEvent(client, actor, {
      action: "set-high-to", entityType: "settings", entityId: 1, detail: changeDetail(current, saved),
    });
    return { highTo: saved, changed: true };
  });
  if (outcome.changed) await writeAudit(db, actor, "set-high-to", outcome.highTo.on ? "on" : "off");
  return outcome.highTo;
}
