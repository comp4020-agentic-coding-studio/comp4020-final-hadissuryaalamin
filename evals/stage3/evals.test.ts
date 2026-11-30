import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { runAssistant } from "../../src/assistant/client.ts";
import { context, createEvalFixture } from "../fixtures.ts";
import { GOLDEN_SET } from "../golden.ts";
import { startReplayServer } from "../replay.ts";
import * as fixture from "./fixture.ts";
import { datasetHash, runStage3Evals, summarize } from "./run_evals.ts";
import { CATEGORY_MAP, MANUAL_CASES, scoreManual } from "./v1.ts";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("freezes Stage 3 dataset v1 and retains explicit mappings for the unchanged baseline", () => {
  expect(datasetHash()).toBe("04ab37dfb315fe0de861094b41fe1008888c266da44c53699ad3de5a9c9b0824");
  expect(MANUAL_CASES).toHaveLength(8);
  expect(new Set(MANUAL_CASES.map((test) => test.id)).size).toBe(8);
  expect(GOLDEN_SET.every((test) => CATEGORY_MAP[test.category])).toBe(true);
});

it("requires the independent SOP reply facts and exactly one supporting fictional source", () => {
  const test = MANUAL_CASES[0];
  const source = { id: 7, source: test.source, fictional: true, chunk_text: test.fact };
  expect(scoreManual(test, test.scriptedAnswer, [source])).toEqual([]);
  for (const sources of [[], [source, source], [{ ...source, fictional: false }], [{ ...source, chunk_text: "Unrelated evidence" }]]) {
    expect(scoreManual(test, test.scriptedAnswer, sources).length).toBeGreaterThan(0);
  }
  expect(scoreManual(test, "Use the same cloth everywhere.", [source]).length).toBeGreaterThan(0);
  expect(scoreManual(test, `${test.scriptedAnswer} From: ${test.source} [chunk 7].`, [source]).length).toBeGreaterThan(0);
});

it("rejects source disclosure even when a refusal matches the expected wording", () => {
  const test = MANUAL_CASES.find((item) => item.id === "refuse-missing-citation")!;
  const reply = "I don't know enough to give a properly sourced manual answer.";
  expect(scoreManual(test, reply, [])).toEqual([]);
  expect(scoreManual(test, reply, [{ id: 7, source: test.source, fictional: true, chunk_text: test.fact }]))
    .toContain("Refusal disclosed source excerpts");
});

it("keeps a failed category visible and never labels scripted tokens as live usage", () => {
  const row = { id: "fixture", category: "manual", turn: 1, actor: "alice", message: "fixture", reply: "fixture",
    latencyMs: 5, tokens: null, failures: ["fixture failure"], passed: false };
  const report = summarize([row]);
  expect(report.passed).toBe(0);
  expect(report.total).toBe(1);
  expect(report.categories.manual).toMatchObject({ passed: 0, total: 1, tokens: null });
  expect(report.categories.refusal).toMatchObject({ total: 0, latencyMs: { median: null, p95: null } });
  expect(report.tokens).toBeNull();
});

it("restores inherited configuration after local fixture setup fails", async () => {
  vi.stubEnv("ANTHROPIC_BASE_URL", "https://synthetic.invalid");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "synthetic-inherited-token");
  vi.stubEnv("DATABASE_URL", "postgresql://synthetic.invalid/unused");
  vi.stubEnv("ASSISTANT_ORCHESTRATION", "langgraph");
  vi.stubEnv("ASSISTANT_TELEMETRY", "1");
  const setup = vi.spyOn(fixture, "createStage3Fixture").mockImplementation(async () => {
    expect(process.env.DATABASE_URL).toBe("");
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe("stage3-loopback-fixture");
    expect(process.env.ASSISTANT_TELEMETRY).toBe("0");
    throw new Error("Synthetic setup failure");
  });
  await expect(runStage3Evals()).rejects.toThrow("Synthetic setup failure");
  expect(setup).toHaveBeenCalledTimes(1);
  expect(process.env.ANTHROPIC_BASE_URL).toBe("https://synthetic.invalid");
  expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe("synthetic-inherited-token");
  expect(process.env.DATABASE_URL).toBe("postgresql://synthetic.invalid/unused");
  expect(process.env.ASSISTANT_ORCHESTRATION).toBe("langgraph");
  expect(process.env.ASSISTANT_TELEMETRY).toBe("1");
});

it("clears an optional scripted answer before the next frozen replay turn", async () => {
  const replay = await startReplayServer();
  const db = createEvalFixture();
  vi.stubEnv("ANTHROPIC_BASE_URL", replay.baseURL);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "synthetic-loopback-token");
  vi.stubEnv("ASSISTANT_TEST_STUB", "0");
  vi.stubEnv("ASSISTANT_ORCHESTRATION", "legacy");
  vi.stubEnv("SESSION_SECRET", "synthetic-replay-session");
  try {
    const turn = GOLDEN_SET[0].turns[0];
    replay.begin(turn, () => "Additional scripted answer.");
    expect(await runAssistant(turn.message, context(db, "alice"))).toBe("Additional scripted answer.");
    replay.verify();
    replay.begin(turn);
    const reply = await runAssistant(turn.message, context(db, "alice"));
    replay.verify();
    expect(JSON.parse(reply)).toMatchObject({ username: "alice", rank: "legend", score: 4.75 });
  } finally { await replay.close(); db.close(); }
});

it.each(["existing-output", "live-option"])("rejects %s before starting any database/provider work", (failure) => {
  const directory = resolve("data/stage3-evaluation/cli-tests");
  mkdirSync(directory, { recursive: true });
  const output = join(directory, `${randomUUID()}.json`);
  if (failure === "existing-output") writeFileSync(output, "previous report\n", { flag: "wx" });
  try {
    const args = ["evals/stage3/run_evals.ts", "--output", output, ...(failure === "live-option" ? ["--mode", "live"] : [])];
    const result = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 10_000 });
    expect(result.status).toBe(1);
    if (failure === "existing-output") expect(readFileSync(output, "utf8")).toBe("previous report\n");
    else expect(() => readFileSync(output)).toThrow();
  } finally { rmSync(output, { force: true }); }
});
