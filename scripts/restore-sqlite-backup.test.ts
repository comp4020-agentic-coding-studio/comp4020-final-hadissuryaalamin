import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { createEvalFixture } from "../evals/fixtures.ts";
import { hashPassword } from "../src/auth/password.ts";
import { createSqliteBackup } from "./sqlite-backup.ts";
import { restoreSqliteBackup } from "./restore-sqlite-backup.ts";

it("restores all rows, existing hashes, ranking, claims and role boundaries without changing the verified source", async () => {
  const directory = mkdtempSync(join(tmpdir(), "staycrew-restore-test-"));
  const fixture = createEvalFixture();
  try {
    const password = "restore-fixture-only-password";
    fixture.prepare("UPDATE users SET password_hash = ? WHERE id = 1").run(await hashPassword(password));
    const source = join(directory, "source.db");
    await fixture.backup(source);
    const backup = await createSqliteBackup({ source, output: join(directory, "snapshot.db"), sourceLabel: "fixture" });
    const report = await restoreSqliteBackup({
      source: backup.output, manifest: backup.manifestPath, output: join(directory, "restored.db"),
      credential: { username: "admin", password },
    });
    expect(report.allSixTablesIdentical).toBe(true);
    expect(report.sourceUnchanged).toBe(true);
    expect(report.sourceSha256).toBe(backup.manifest.backup.sha256);
    expect(report.cleanerProfilesChecked).toBe(3);
    expect(report.checks.cleanerStatusAndRoleBoundaries).toBe(true);
    expect(report.credentialCheck).toEqual({ performed: true, role: "admin" });
  } finally {
    fixture.close();
    const target = resolve(directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("staycrew-restore-test-")) {
      throw new Error("Refusing cleanup outside the restore test directory");
    }
    rmSync(target, { recursive: true, force: true });
  }
});
