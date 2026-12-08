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
    const { created, updated, collisions } = await importItems(db, parsed);
    console.log(`Created ${created} stock item(s). Filled missing details on ${updated}.`);
    for (const name of collisions) {
      const first = parsed.items.find((item) => item.name === name)!;
      const target = first.par === null ? "no par" : `par ${first.par}${first.par_unit ? ` ${first.par_unit}` : ""}`;
      console.warn(`Duplicate name "${name}". The supplier file applies to the first row (${first.category}, ${target}). Rename the catalogue items so they are easy to tell apart and assign suppliers or units where needed.`);
    }
  } finally { await db.close(); }
}

void main().catch((error: unknown) => {
  console.error(`Stock import failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
