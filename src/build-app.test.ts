import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

it("imports the app factory without starting the runtime or opening the default database", () => {
  const probe = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from 'node:assert/strict';
    import { existsSync } from 'node:fs';
    delete process.env.SESSION_SECRET;
    const { buildApp } = await import(${JSON.stringify(pathToFileURL(resolve("src/build-app.ts")).href)});
    assert.equal(typeof buildApp, 'function');
    assert.equal(process.env.SESSION_SECRET, undefined);
    assert.equal(existsSync(process.env.DB_PATH), false);
  `], {
    env: { ...process.env, VERCEL: "0", DATABASE_URL: "", DB_PATH: resolve("data", `factory-import-${randomUUID()}`, "app.db") },
    encoding: "utf8",
    timeout: 10_000,
  });
  expect(probe.error).toBeUndefined();
  expect(probe.status, probe.stderr).toBe(0);
});
