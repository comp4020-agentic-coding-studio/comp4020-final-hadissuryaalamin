import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("explains an existing sandbox session without overwriting it or exposing provider credentials", () => {
  const directory = mkdtempSync(join(tmpdir(), "staycrew-local-rag-"));
  const local = join(directory, "data", "local-rag");
  mkdirSync(local, { recursive: true });
  const session = JSON.stringify({ pid: process.pid, status: "starting" });
  const token = "fixture-provider-secret-never-print";
  writeFileSync(join(local, "anthropic.env"), `ANTHROPIC_AUTH_TOKEN=${token}\n`);
  writeFileSync(join(local, "session.json"), session);
  try {
    const result = spawnSync(process.execPath, [resolve("scripts/dev-rag.ts")], {
      cwd: directory, encoding: "utf8", timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Local RAG session already exists: data/local-rag/session.json.");
    expect(result.stderr).toContain("docs/guides/local-rag.md");
    expect(result.stdout + result.stderr).not.toContain(token);
    expect(readFileSync(join(local, "session.json"), "utf8")).toBe(session);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 20_000);
