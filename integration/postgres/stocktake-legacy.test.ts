import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";

// Child-first, the order the retire migration uses.
const LEGACY_TABLES = [
  "delivery_lines", "deliveries", "purchase_order_lines", "purchase_orders",
  "stock_counts", "stocktake_sessions", "soiled_linen_reports", "stock_items", "tool_access",
];
const LEGACY_SORTED = [...LEGACY_TABLES].sort();
const PROBE = "stocktake_retire_probe";
const RETIRE_SQL = "supabase/migrations/20261212090000_stocktake_retire_legacy.sql";

// The shared setup applies every migration, so the nine tables are already gone.
// Rebuild them from the immutable 20261208 history to rehearse the drop.
const legacyFiles = readdirSync("supabase/migrations")
  .filter((name) => name.startsWith("20261208") && name.endsWith(".sql"))
  .sort();

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));

async function present(): Promise<string[]> {
  const rows = (await owner.query(
    `SELECT relname FROM pg_class
     WHERE relnamespace = 'staycrew'::regnamespace AND relkind = 'r' AND relname = ANY($1::text[])
     ORDER BY relname`,
    [LEGACY_TABLES],
  )).rows as { relname: string }[];
  return rows.map((row) => row.relname);
}

async function exists(name: string): Promise<boolean> {
  return (await owner.query("SELECT to_regclass($1) AS oid", [`staycrew.${name}`])).rows[0].oid !== null;
}

async function cleanup(): Promise<void> {
  await owner.query(`DROP TABLE IF EXISTS staycrew.${PROBE}`);
  for (const table of LEGACY_TABLES) await owner.query(`DROP TABLE IF EXISTS staycrew.${table}`);
  await owner.query("DELETE FROM staycrew.users WHERE id = 901");
}

async function recreateLegacyTables(): Promise<void> {
  for (const file of legacyFiles) {
    await owner.transaction(async (client) => {
      await client.query(readFileSync(join("supabase/migrations", file), "utf8"));
    });
  }
}

async function seed(): Promise<void> {
  await owner.query("INSERT INTO staycrew.users (id, username, password_hash, role) VALUES (901, 'retire-probe', 'x', 'admin')");
  const item = (await owner.query("INSERT INTO staycrew.stock_items (name, category, stocktake_type) VALUES ('legacy item', 'linen', 'stock') RETURNING id")).rows[0].id;
  const session = (await owner.query("INSERT INTO staycrew.stocktake_sessions (type) VALUES ('stock') RETURNING id")).rows[0].id;
  await owner.query("INSERT INTO staycrew.stock_counts (session_id, item_id, quantity) VALUES ($1, $2, 4)", [session, item]);
  const order = (await owner.query("INSERT INTO staycrew.purchase_orders (reference, supplier, created_from_session_id) VALUES ('PO-LEGACY-1', 'Legacy Supplier', $1) RETURNING id", [session])).rows[0].id;
  const line = (await owner.query("INSERT INTO staycrew.purchase_order_lines (order_id, item_id, item_name, counted, requested) VALUES ($1, $2, 'legacy item', 4, 6) RETURNING id", [order, item])).rows[0].id;
  const delivery = (await owner.query("INSERT INTO staycrew.deliveries (order_id) VALUES ($1) RETURNING id", [order])).rows[0].id;
  await owner.query("INSERT INTO staycrew.delivery_lines (delivery_id, order_line_id, quantity) VALUES ($1, $2, 2)", [delivery, line]);
  await owner.query("INSERT INTO staycrew.soiled_linen_reports (arrival_date, sheet_type, pieces) VALUES ('2026-12-12', 'plain', 3)");
  await owner.query("INSERT INTO staycrew.tool_access (user_id, tool_slug, tool_role) VALUES (901, 'stocktake', 'admin')");
}

beforeEach(async () => {
  await cleanup();
  await recreateLegacyTables();
});

afterAll(async () => {
  await cleanup();
  await owner.close();
});

describe("retiring the nine legacy Stocktake tables", () => {
  it("drops all nine tables, with data, while unrelated tables survive", async () => {
    await seed();
    expect(await present()).toEqual(LEGACY_SORTED);
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.stock_items")).rows[0].count).toBe(1);

    await owner.transaction(async (client) => {
      await client.query(readFileSync(RETIRE_SQL, "utf8"));
    });

    expect(await present()).toEqual([]);
    expect(await exists("users")).toBe(true);
    expect(await exists("doc_chunks")).toBe(true);
  });

  it("runs cleanly when the tables are already absent", async () => {
    await owner.query(`DROP TABLE IF EXISTS staycrew.${PROBE}`);
    for (const table of LEGACY_TABLES) await owner.query(`DROP TABLE IF EXISTS staycrew.${table}`);
    expect(await present()).toEqual([]);

    await expect(owner.transaction(async (client) => {
      await client.query(readFileSync(RETIRE_SQL, "utf8"));
    })).resolves.toBeUndefined();

    expect(await present()).toEqual([]);
    expect(await exists("users")).toBe(true);
  });

  it("stops on an unexpected dependency and leaves everything in place", async () => {
    await seed();
    await owner.query(`CREATE TABLE staycrew.${PROBE} (
      id bigint generated by default as identity primary key,
      item_id bigint NOT NULL REFERENCES staycrew.stock_items(id)
    )`);

    await expect(owner.transaction(async (client) => {
      await client.query(readFileSync(RETIRE_SQL, "utf8"));
    })).rejects.toMatchObject({ code: "2BP01" });

    expect(await present()).toEqual(LEGACY_SORTED);
    expect(await exists(PROBE)).toBe(true);
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.stock_items")).rows[0].count).toBe(1);
  });
});
