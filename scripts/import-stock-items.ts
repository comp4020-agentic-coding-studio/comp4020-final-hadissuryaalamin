import { readFile } from "node:fs/promises";
import { createConnection, resolveDbPath } from "../src/db/connection.ts";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { importItems, parseItems } from "../src/stock/import.ts";

async function main() {
  const [itemsPath = "data/import/canstay-stock-items-2026-12-08.tsv", suppliersPath = "data/import/canstay-item-suppliers-2026-12-08.tsv"] = process.argv.slice(2);
  const [items, suppliers] = await Promise.all([readFile(itemsPath, "utf8"), readFile(suppliersPath, "utf8")]);
  const parsed = parseItems(items, suppliers);
  const db = process.env.DATABASE_URL ? new PostgresDatabase(process.env.DATABASE_URL) : createConnection(resolveDbPath());
  try {
    if (db instanceof PostgresDatabase) await db.assertRuntimePrivileges();
    console.log(JSON.stringify(await importItems(db, parsed), null, 2));
  } finally { await db.close(); }
}

void main().catch((error: unknown) => {
  console.error(`Stock import failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
