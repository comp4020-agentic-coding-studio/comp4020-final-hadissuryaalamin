import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { createReadStream, closeSync, existsSync, mkdirSync, openSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const TABLES = ["users", "cleaners", "reviews", "properties", "picks", "assistant_usage"] as const;

export function inspectSnapshot(db: Database.Database) {
  const integrity = db.pragma("integrity_check") as { integrity_check: string }[];
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") throw new Error("SQLite integrity check failed");
  if ((db.pragma("foreign_key_check") as unknown[]).length > 0) throw new Error("SQLite contains broken foreign-key relationships");
  const counts = Object.fromEntries(TABLES.map((table) => [table,
    (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count,
  ]));
  const duplicatePropertyNames = (db.prepare(
    "SELECT COUNT(*) AS count FROM (SELECT 1 FROM properties GROUP BY lower(trim(name)) HAVING COUNT(*) > 1)",
  ).get() as { count: number }).count;
  const roleMismatches = (db.prepare(
    "SELECT COUNT(*) AS count FROM cleaners c JOIN users u ON u.id = c.user_id WHERE u.role <> 'cleaner'",
  ).get() as { count: number }).count;
  const overCapacity = (db.prepare(
    "SELECT COUNT(*) AS count FROM (SELECT c.user_id FROM cleaners c JOIN picks p ON p.cleaner_id = c.user_id " +
    "GROUP BY c.user_id, c.rank HAVING COUNT(*) > CASE c.rank WHEN 'legend' THEN 5 WHEN 'awesome' THEN 3 ELSE 0 END)",
  ).get() as { count: number }).count;
  return { counts, integrity: "ok", foreignKeys: "ok", duplicatePropertyNames, roleMismatches, overCapacity };
}

/** Uses SQLite's online backup API, including committed data in the WAL. */
export async function createSqliteBackup(options: { source: string; output: string; sourceLabel: string }) {
  if (!options.sourceLabel.trim()) throw new Error("A source label is required; label local rehearsals explicitly");
  const source = realpathSync(resolve(options.source));
  const output = resolve(options.output);
  const manifestPath = `${output}.manifest.json`;
  if (source === output || existsSync(output) || existsSync(manifestPath)) throw new Error("Backup destination already exists; choose a new filename");
  mkdirSync(dirname(output), { recursive: true });
  const db = new Database(source, { readonly: true, fileMustExist: true });
  let reserved = false;
  let manifestCreated = false;
  try {
    // Exclusive reservation prevents accidental overwrite, including symlinks.
    closeSync(openSync(output, "wx", 0o600));
    reserved = true;
    await db.backup(output);
    const snapshot = new Database(output, { readonly: true, fileMustExist: true });
    let inspection;
    try { inspection = inspectSnapshot(snapshot); } finally { snapshot.close(); }
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(output)) hash.update(chunk);
    const manifest = {
      version: 1, createdAt: new Date().toISOString(),
      source: { label: options.sourceLabel.trim(), filename: basename(source) },
      backup: { filename: basename(output), bytes: statSync(output).size, sha256: hash.digest("hex") },
      ...inspection,
    };
    // Reserve the manifest too; never truncate another operator's manifest.
    const descriptor = openSync(manifestPath, "wx", 0o600);
    manifestCreated = true;
    try { writeFileSync(descriptor, JSON.stringify(manifest, null, 2) + "\n"); } finally { closeSync(descriptor); }
    return { output, manifestPath, manifest };
  } catch (error) {
    if (manifestCreated) unlinkSync(manifestPath);
    if (reserved) unlinkSync(output);
    throw error;
  } finally {
    db.close();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: "string" }, output: { type: "string" }, "source-label": { type: "string" },
  } });
  if (!values.source || !values.output || !values["source-label"]) {
    throw new Error("Usage: pnpm db:backup --source <sqlite-file> --output <private-backup.db> --source-label <origin>");
  }
  const result = await createSqliteBackup({ source: values.source, output: values.output, sourceLabel: values["source-label"] });
  console.log(JSON.stringify(result, null, 2));
  if (result.manifest.duplicatePropertyNames || result.manifest.roleMismatches || result.manifest.overCapacity) {
    console.error("Snapshot preserved; resolve the manifest's data issues before PostgreSQL import.");
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error && error.message.startsWith("Usage:") ? error.message :
      "Backup failed. Check the source, six required tables, destination, and SQLite integrity; no source data was changed.");
    process.exitCode = 1;
  });
}
