import Database from "better-sqlite3";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { verifySqliteBackup } from "./verify-sqlite-backup.ts";

export const IMPORT_TABLES = [
  { name: "users", key: "id", columns: ["id", "username", "password_hash", "role"] },
  { name: "cleaners", key: "user_id", columns: ["user_id", "rank", "slack_user_id"] },
  { name: "reviews", key: "id", columns: ["id", "cleaner_id", "stars", "period", "created_at"] },
  { name: "properties", key: "id", columns: ["id", "name", "address"] },
  { name: "picks", key: "id", columns: ["id", "cleaner_id", "property_id", "slot"] },
  { name: "assistant_usage", key: "id", columns: ["id", "user_id", "input_tokens", "output_tokens", "created_at"] },
] as const;

type SourceRow = Record<string, unknown>;

/** A one-time, all-or-nothing import. No upserts, truncation, or source writes. */
export async function importSqliteToPostgres(options: {
  source: string; manifest: string; target: PostgresDatabase;
}) {
  const verified = await verifySqliteBackup(options);
  if (verified.duplicatePropertyNames || verified.roleMismatches || verified.overCapacity) {
    throw new Error("Resolve source name, role, or capacity issues before import");
  }
  const sqlite = new Database(resolve(options.source), { readonly: true, fileMustExist: true });
  const rows = new Map<string, SourceRow[]>();
  const nextIds = new Map<string, number>();
  try {
    for (const table of IMPORT_TABLES) {
      const sourceRows = sqlite.prepare(`SELECT ${table.columns.join(", ")} FROM ${table.name} ORDER BY ${table.key}`).all() as SourceRow[];
      for (const row of sourceRows) {
        for (const field of [table.key, "cleaner_id", "property_id", "user_id"]) {
          if (field in row && (!Number.isSafeInteger(row[field]) || Number(row[field]) < 1)) {
            throw new Error("Source contains an ID outside the application's safe range");
          }
        }
        if ("created_at" in row && (typeof row.created_at !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.created_at) ||
          !Number.isFinite(Date.parse(row.created_at)) || new Date(row.created_at).toISOString() !== row.created_at)) {
          throw new Error("Source contains a noncanonical timestamp; resolve it before import");
        }
      }
      rows.set(table.name, sourceRows);
      if (table.key === "id") {
        const sequence = sqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(table.name) as { seq: number } | undefined;
        const highest = sourceRows.reduce((max, row) => Math.max(max, Number(row.id)), sequence?.seq ?? 0);
        if (!Number.isSafeInteger(highest) || highest < 0 || highest >= Number.MAX_SAFE_INTEGER) {
          throw new Error("Source sequence exceeds the application's safe range");
        }
        nextIds.set(table.name, highest + 1);
      }
    }
  } finally { sqlite.close(); }

  await options.target.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(8020, 4020)");
    await client.query(`LOCK TABLE ${IMPORT_TABLES.map((table) => `staycrew.${table.name}`).join(", ")} IN ACCESS EXCLUSIVE MODE`);
    for (const table of IMPORT_TABLES) {
      const existing = await client.query(`SELECT count(*) AS count FROM staycrew.${table.name}`);
      if (existing.rows[0].count !== 0) throw new Error("Import target must be empty; existing data was not changed");
    }
    for (const table of IMPORT_TABLES) {
      const sourceRows = rows.get(table.name)!;
      for (let start = 0; start < sourceRows.length; start += 250) {
        const batch = sourceRows.slice(start, start + 250);
        const parameters: unknown[] = [];
        const tuples = batch.map((row) => `(${table.columns.map((column) => {
          parameters.push(row[column]);
          return `$${parameters.length}`;
        }).join(", ")})`);
        await client.query(`INSERT INTO staycrew.${table.name} (${table.columns.join(", ")}) VALUES ${tuples.join(", ")}`, parameters);
      }
    }
    for (const table of IMPORT_TABLES) {
      const imported = await client.query(`SELECT ${table.columns.join(", ")} FROM staycrew.${table.name} ORDER BY ${table.key}`);
      if (JSON.stringify(imported.rows) !== JSON.stringify(rows.get(table.name))) {
        throw new Error("Imported rows do not match the verified snapshot; transaction rolled back");
      }
    }
    // RESTART is transactional and also preserves SQLite AUTOINCREMENT's
    // high-water mark after deleted IDs. setval() would not roll back.
    for (const [table, nextId] of nextIds) {
      await client.query(`ALTER TABLE staycrew.${table} ALTER COLUMN id RESTART WITH ${nextId}`);
    }
    const finalCheck = await verifySqliteBackup(options);
    if (finalCheck.sha256 !== verified.sha256) throw new Error("Source changed during import; transaction rolled back");
  });
  return {
    completedAt: new Date().toISOString(), source: basename(options.source), sourceSha256: verified.sha256,
    counts: verified.counts, tablesVerified: IMPORT_TABLES.length, sequencesReset: nextIds.size,
    everyFieldPreserved: true, sourceUnchanged: true,
  };
}

async function main() {
  const { values } = parseArgs({ options: { source: { type: "string" }, manifest: { type: "string" } } });
  if (!values.source || !values.manifest) throw new Error("Usage: pnpm db:import --source <snapshot.db> --manifest <source-manifest.json>");
  // Deliberately separate from the runtime DATABASE_URL; import requires an
  // owner connection and refuses a nonempty schema.
  const url = process.env.IMPORT_DATABASE_URL;
  if (!url) throw new Error("Configure IMPORT_DATABASE_URL privately before import");
  const target = new PostgresDatabase(url);
  try { console.log(JSON.stringify(await importSqliteToPostgres({ source: values.source, manifest: values.manifest, target }), null, 2)); }
  finally { await target.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    const safe = ["Usage:", "Configure IMPORT_DATABASE_URL", "Resolve source", "Source contains", "Source sequence", "Import target", "Imported rows"];
    console.error(error instanceof Error && safe.some((prefix) => error.message.startsWith(prefix)) ? error.message :
      "PostgreSQL import failed. Check schema, owner access, source constraints, and private logs. No source records were modified.");
    process.exitCode = 1;
  });
}
