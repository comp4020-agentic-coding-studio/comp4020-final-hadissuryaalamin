import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createConnection } from "../src/db/connection.ts";
import { createSqliteBackup } from "./sqlite-backup.ts";
import { verifySqliteBackup } from "./verify-sqlite-backup.ts";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    const target = resolve(directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("staycrew-verify-test-")) {
      throw new Error("Refusing cleanup outside the backup verification test directory");
    }
    rmSync(target, { recursive: true, force: true });
  }
});
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "staycrew-verify-test-"));
  directories.push(directory);
  const source = join(directory, "live.db");
  const output = join(directory, "backup.db");
  const db = createConnection(source);
  try {
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('fixture', 'fixture-hash', 'admin')").run();
    return await createSqliteBackup({ source, output, sourceLabel: "fixture" });
  } finally { db.close(); }
}

it("verifies a standalone snapshot using the source checksum, size, counts, and relationships", async () => {
  const backup = await fixture();
  const report = await verifySqliteBackup({ source: backup.output, manifest: backup.manifestPath });
  expect(report.sha256).toBe(backup.manifest.backup.sha256);
  expect(report.counts.users).toBe(1);
  expect(report.foreignKeys).toBe("ok");
});

it("rejects a corrupted download even when the file size is unchanged", async () => {
  const backup = await fixture();
  const bytes = readFileSync(backup.output);
  bytes[200] ^= 0xff;
  writeFileSync(backup.output, bytes);
  await expect(verifySqliteBackup({ source: backup.output, manifest: backup.manifestPath })).rejects.toThrow("checksum");
});

it("rejects manifest counts that disagree with the actual snapshot", async () => {
  const backup = await fixture();
  backup.manifest.counts.users++;
  writeFileSync(backup.manifestPath, JSON.stringify(backup.manifest));
  await expect(verifySqliteBackup({ source: backup.output, manifest: backup.manifestPath })).rejects.toThrow("table counts");
});

it("rejects an adjacent WAL so verified reads cannot include unverified sidecar data", async () => {
  const backup = await fixture();
  writeFileSync(`${backup.output}-wal`, "not part of the verified snapshot");
  await expect(verifySqliteBackup({ source: backup.output, manifest: backup.manifestPath })).rejects.toThrow("adjacent WAL");
});
