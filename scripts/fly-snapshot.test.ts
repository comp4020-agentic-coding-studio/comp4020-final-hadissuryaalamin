import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import Database from "better-sqlite3";
import { createConnection } from "../src/db/connection.ts";

it("runs the stdin snapshot script against committed WAL and verifies its transfer manifest", () => {
  const directory = mkdtempSync(join(tmpdir(), "staycrew-fly-snapshot-test-"));
  const source = join(directory, "source.db");
  const output = join(directory, "snapshot.db");
  const db = createConnection(source);
  try {
    db.pragma("wal_autocheckpoint = 0");
    db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (42, 'fixture', 'preserved-hash', 'admin')").run();
    expect(statSync(`${source}-wal`).size).toBeGreaterThan(0);
    const stdout = execFileSync(process.execPath, ["-", "--source", source, "--output", output, "--app-root", process.cwd()], {
      input: readFileSync(resolve("scripts/fly-snapshot.cjs")), encoding: "utf8",
    });
    const record = JSON.parse(stdout.trim().replace(/^STAYCREW_SNAPSHOT /, ""));
    expect(record.manifest.counts).toEqual({ users: 1, cleaners: 0, reviews: 0, properties: 0, picks: 0, assistant_usage: 0 });
    expect(record.manifest.source.walBytesBeforeBackup).toBeGreaterThan(0);
    expect(record.manifest.backup.sha256).toBe(createHash("sha256").update(readFileSync(output)).digest("hex"));
    expect(JSON.parse(readFileSync(`${output}.manifest.json`, "utf8"))).toEqual(record.manifest);
    const restored = new Database(output, { readonly: true });
    try { expect(restored.prepare("SELECT id, password_hash FROM users").get()).toEqual({ id: 42, password_hash: "preserved-hash" }); }
    finally { restored.close(); }
  } finally {
    db.close();
    const target = resolve(directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("staycrew-fly-snapshot-test-")) {
      throw new Error("Refusing cleanup outside the snapshot test directory");
    }
    rmSync(target, { recursive: true, force: true });
  }
});
