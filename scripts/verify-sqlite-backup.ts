import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { inspectSnapshot, TABLES } from "./sqlite-backup.ts";

interface BackupManifest {
  version: number;
  backup: { bytes: number; sha256: string };
  counts: Record<(typeof TABLES)[number], number>;
}

function parseManifest(file: string): BackupManifest {
  const value = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as Partial<BackupManifest>;
  const counts = value.counts;
  if (value.version !== 1 || !value.backup || !Number.isSafeInteger(value.backup.bytes) || value.backup.bytes < 0 ||
    typeof value.backup.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(value.backup.sha256) ||
    !counts || TABLES.some((table) => !Number.isSafeInteger(counts[table]) || counts[table] < 0)) {
    throw new Error("Invalid backup manifest");
  }
  return value as BackupManifest;
}

/** Checks the downloaded file against the source manifest before opening it. */
export async function verifySqliteBackup(options: { source: string; manifest: string }) {
  const source = realpathSync(resolve(options.source));
  const manifest = parseManifest(options.manifest);
  if (statSync(source).size !== manifest.backup.bytes) throw new Error("Backup size does not match its manifest");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(source)) hash.update(chunk);
  const sha256 = hash.digest("hex");
  if (sha256 !== manifest.backup.sha256.toLowerCase()) throw new Error("Backup checksum does not match its manifest");
  if (existsSync(`${source}-wal`) && statSync(`${source}-wal`).size > 0) {
    throw new Error("Expected a standalone snapshot; adjacent WAL contains data");
  }
  const db = new Database(source, { readonly: true, fileMustExist: true });
  let inspection;
  try { inspection = inspectSnapshot(db); } finally { db.close(); }
  if (TABLES.some((table) => inspection.counts[table] !== manifest.counts[table])) {
    throw new Error("Backup table counts do not match its manifest");
  }
  return { verifiedAt: new Date().toISOString(), filename: basename(source), bytes: manifest.backup.bytes, sha256, ...inspection };
}

async function main() {
  const { values } = parseArgs({ options: { source: { type: "string" }, manifest: { type: "string" } } });
  if (!values.source || !values.manifest) {
    throw new Error("Usage: pnpm db:verify --source <snapshot.db> --manifest <source-manifest.json>");
  }
  const report = await verifySqliteBackup({ source: values.source, manifest: values.manifest });
  console.log(JSON.stringify(report, null, 2));
  if (report.duplicatePropertyNames || report.roleMismatches || report.overCapacity) {
    console.error("Snapshot verified; resolve the reported data issues before importing into PostgreSQL.");
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    const safePrefixes = ["Usage:", "Invalid backup manifest", "Backup size", "Backup checksum", "Backup table counts", "Expected a standalone", "SQLite"];
    console.error(error instanceof Error && safePrefixes.some((prefix) => error.message.startsWith(prefix)) ?
      error.message : "Backup verification failed; check the snapshot and source manifest paths.");
    process.exitCode = 1;
  });
}
