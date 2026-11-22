import Database from "better-sqlite3";
import { mkdtempSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createConnection } from "../src/db/connection.ts";
import { createSqliteBackup } from "./sqlite-backup.ts";

const directories: string[] = [];
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "staycrew-backup-test-"));
  directories.push(directory);
  const source = join(directory, "source.db");
  return { source, output: join(directory, "backup.db"), db: createConnection(source) };
}
afterEach(() => {
  for (const directory of directories.splice(0)) {
    const target = resolve(directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("staycrew-backup-test-")) {
      throw new Error("Refusing to clean up outside the backup test directory");
    }
    rmSync(target, { recursive: true, force: true });
  }
});

describe("SQLite migration backups", () => {
  it("captures committed WAL data and reopens the snapshot without its source WAL", async () => {
    const { db, source, output } = fixture();
    try {
      db.pragma("wal_autocheckpoint = 0");
      db.pragma("user_version = 7");
      db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (42, 'fixture', 'hash-preserved', 'cleaner')").run();
      db.prepare("INSERT INTO cleaners (user_id, rank, slack_user_id) VALUES (42, 'awesome', 'UEVAL42')").run();
      expect(statSync(`${source}-wal`).size).toBeGreaterThan(0);
      const result = await createSqliteBackup({ source, output, sourceLabel: "fixture; not Fly production" });
      expect(result.manifest.counts).toEqual({ users: 1, cleaners: 1, reviews: 0, properties: 0, picks: 0, assistant_usage: 0 });
      expect(result.manifest.backup.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.parse(readFileSync(result.manifestPath, "utf8"))).toEqual(result.manifest);
      const restored = new Database(output, { readonly: true });
      try {
        expect(restored.prepare("SELECT id, password_hash FROM users").get()).toEqual({ id: 42, password_hash: "hash-preserved" });
        expect(restored.prepare("SELECT slack_user_id FROM cleaners").get()).toEqual({ slack_user_id: "UEVAL42" });
        expect(restored.pragma("user_version", { simple: true })).toBe(7);
      } finally { restored.close(); }
      expect(db.pragma("user_version", { simple: true })).toBe(7);
      expect(db.prepare("SELECT COUNT(*) AS count FROM users").get()).toEqual({ count: 1 });
    } finally { db.close(); }
  });

  it("refuses to overwrite the source, an existing backup, or its manifest", async () => {
    const { db, source, output } = fixture();
    try {
      await expect(createSqliteBackup({ source, output: source, sourceLabel: "fixture" })).rejects.toThrow("already exists");
      writeFileSync(output, "keep this backup");
      await expect(createSqliteBackup({ source, output, sourceLabel: "fixture" })).rejects.toThrow("already exists");
      expect(readFileSync(output, "utf8")).toBe("keep this backup");
      const otherOutput = `${output}.other`;
      writeFileSync(`${otherOutput}.manifest.json`, "keep this manifest");
      await expect(createSqliteBackup({ source, output: otherOutput, sourceLabel: "fixture" })).rejects.toThrow("already exists");
    } finally { db.close(); }
  });

  it("rejects broken relationships and removes an incomplete backup without modifying the source", async () => {
    const { db, source, output } = fixture();
    try {
      db.pragma("foreign_keys = OFF");
      db.prepare("INSERT INTO picks (cleaner_id, property_id, slot) VALUES (999, 999, 1)").run();
      await expect(createSqliteBackup({ source, output, sourceLabel: "fixture" })).rejects.toThrow("foreign-key");
      expect(existsSync(output)).toBe(false);
      expect(existsSync(`${output}.manifest.json`)).toBe(false);
      expect(db.prepare("SELECT COUNT(*) AS count FROM picks").get()).toEqual({ count: 1 });
    } finally { db.close(); }
  });

  it("reports existing normalized name collisions for import remediation", async () => {
    const { db, source, output } = fixture();
    try {
      db.exec("DROP INDEX idx_properties_name");
      db.prepare("INSERT INTO properties (name, address) VALUES ('Unit 4', 'fixture'), (' unit 4 ', 'fixture')").run();
      const result = await createSqliteBackup({ source, output, sourceLabel: "local-rehearsal" });
      expect(result.manifest.duplicatePropertyNames).toBe(1);
      expect(result.manifest.counts.properties).toBe(2);
    } finally { db.close(); }
  });
});
