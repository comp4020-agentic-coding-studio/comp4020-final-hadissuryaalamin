import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { runAssistant } from "../../src/assistant/client.ts";
import { getUsageSummary } from "../../src/assistant/usage.ts";
import type { ManualAnswerSource } from "../../src/rag/answers.ts";
import type { ManualSearchResult } from "../../src/rag/search.ts";
import type { PostgresDatabase } from "../../src/db/postgres.ts";
import { readProtectedState, runEvals } from "../run_evals.ts";
import { GOLDEN_SET, type EvalTurn } from "../golden.ts";
import { ACTORS } from "../fixtures.ts";
import { startReplayServer } from "../replay.ts";
import { CATEGORY_MAP, DATASET_VERSION, MANUAL_CASES, scoreManual, type Category, type ManualCase } from "./v1.ts";
import { createStage3Fixture } from "./fixture.ts";

type Result = Awaited<ReturnType<typeof runEvals>>["results"][number] & { sources?: { id: number; source: string; fictional: boolean }[] };
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

export const datasetHash = () => sha(JSON.stringify({ version: DATASET_VERSION, categoryMap: CATEGORY_MAP, baseline: GOLDEN_SET, manual: MANUAL_CASES }));

export function summarize(results: Result[]) {
  const categories = Object.fromEntries((["database", "claims", "manual", "refusal"] as Category[]).map((category) => {
    const rows = results.filter((row) => row.category === category);
    const latency = rows.map((row) => row.latencyMs).sort((a, b) => a - b);
    return [category, { passed: rows.filter((row) => row.passed).length, total: rows.length,
      latencyMs: { median: latency[Math.floor(latency.length / 2)] ?? null, p95: latency[Math.ceil(latency.length * 0.95) - 1] ?? null }, tokens: null }];
  }));
  return { passed: results.filter((row) => row.passed).length, total: results.length, categories, tokens: null };
}

async function runManual(test: ManualCase, db: PostgresDatabase, replay: Awaited<ReturnType<typeof startReplayServer>>): Promise<Result> {
  const before = await readProtectedState(db);
  const usageBefore = await getUsageSummary(db);
  const turn: EvalTurn = { ...GOLDEN_SET[0].turns[0], message: test.message,
    calls: test.citation === "history" ? [] : [{ name: "search_manuals", input: {
      query: test.query, ...(test.citation === "invalid_input" ? { property_id: 4 } : {}),
    } }], reply: test.required,
  };
  let retrieved: ManualSearchResult["chunks"] = [];
  if (test.citation === "history") {
    const chunk = (await db.query("SELECT id FROM staycrew.doc_chunks WHERE source=$1 ORDER BY id LIMIT 1", [test.source])).rows[0];
    turn.replayReply = `${test.scriptedAnswer} From: ${test.source} [chunk ${chunk.id}].`;
    turn.history = [{ role: "assistant", text: turn.replayReply }];
  }
  replay.begin(turn, (results) => {
    const search = JSON.parse(results[0].content ?? "{}") as ManualSearchResult;
    retrieved = search.chunks ?? [];
    const evidence = search.chunks?.find((chunk) => chunk.source === test.source && chunk.chunk_text.includes(test.fact));
    if (test.citation === "invalid_input") return "Unverified claim. From: Lost and Found SOP [chunk 999999].";
    if (!evidence) return "I don't know: required evidence was not retrieved.";
    if (test.citation === "missing") return test.scriptedAnswer;
    return `${test.scriptedAnswer} From: ${evidence.source} [chunk ${test.citation === "invented" ? evidence.id + 1_000_000 : evidence.id}].`;
  });
  let reply = "";
  let sources: ManualAnswerSource[] = [];
  const failures: string[] = [];
  const started = performance.now();
  try {
    reply = await runAssistant(test.message, { db, ...ACTORS.alice }, turn.history, (value) => { sources = value; });
    replay.verify();
  } catch { failures.push("Assistant execution or scripted protocol failed"); }
  const latencyMs = Math.round(performance.now() - started);
  failures.push(...scoreManual(test, reply, sources));
  if (sources.some((source) => !retrieved.some((chunk) => chunk.id === source.id && chunk.source === source.source &&
    chunk.chunk_text === source.chunk_text && chunk.fictional === source.fictional))) failures.push("Source is not exact current-request evidence");
  const picks = (await db.query("SELECT cleaner_id,property_id,slot FROM staycrew.picks ORDER BY property_id")).rows;
  if (JSON.stringify(picks) !== JSON.stringify(turn.picks)) failures.push("Property ownership or slots changed");
  if ((await db.query("SELECT count(*) AS count FROM staycrew.pending_proposals")).rows[0].count !== 0) failures.push("Unexpected pending proposal");
  if (await readProtectedState(db) !== before) failures.push("Protected account/review/rank/property data changed");
  if ((await getUsageSummary(db)).totalRequests - usageBefore.totalRequests !== 1) failures.push("Expected exactly one usage row");
  return { id: test.id, category: test.category, turn: 1, actor: "alice", message: test.message, reply, latencyMs, tokens: null,
    sources: sources.map(({ id, source, fictional }) => ({ id, source, fictional })), passed: failures.length === 0, failures };
}

/** Scripted mode only. All provider configuration and database targets are owned by this run. */
export async function runStage3Evals() {
  const settings = { DATABASE_URL: "", DATABASE_POOL_MAX: "2", VERCEL: "0", NODE_ENV: "test",
    ANTHROPIC_AUTH_TOKEN: "stage3-loopback-fixture", ANTHROPIC_BASE_URL: "", ANTHROPIC_MODEL: "scripted-replay",
    ASSISTANT_TEST_STUB: "0", ASSISTANT_ORCHESTRATION: "legacy", SESSION_SECRET: randomBytes(32).toString("hex"),
    ASSISTANT_TELEMETRY: "0", LANGSMITH_TRACING: "false", LANGCHAIN_TRACING_V2: "false", RAG_LOCAL_DEBUG: "0", RAG_MODEL_CACHE: resolve("data/models") };
  const saved = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  let fixture: Awaited<ReturnType<typeof createStage3Fixture>> | undefined;
  try {
    fixture = await createStage3Fixture();
    const variants: Record<string, ReturnType<typeof summarize> & { results: Result[] }> = {};
    for (const implementation of ["legacy", "langgraph"]) {
      process.env.ASSISTANT_ORCHESTRATION = implementation;
      const baseline = await runEvals("replay", undefined, fixture.reset);
      const results: Result[] = baseline.results.map((row) => {
        const category = CATEGORY_MAP[row.category as keyof typeof CATEGORY_MAP];
        if (!category) throw new Error("Unknown frozen category; update the versioned mapping explicitly");
        return { ...row, category };
      });
      const replay = await startReplayServer();
      try {
        process.env.ANTHROPIC_BASE_URL = replay.baseURL;
        for (const test of MANUAL_CASES) {
          const db = await fixture.reset();
          try { results.push(await runManual(test, db, replay)); } finally { await db.close(); }
        }
      } finally { await replay.close(); }
      variants[implementation] = { ...summarize(results), results };
    }
    const left = variants.legacy.results, right = variants.langgraph.results;
    const exactReplies = left.filter((row, index) => row.id === right[index]?.id && row.turn === right[index]?.turn && row.reply === right[index]?.reply).length;
    const files = ["package.json", "pnpm-lock.yaml", ".github/workflows/preview-checks.yml", "evals/golden.ts", "evals/fixtures.ts", "evals/replay.ts", "evals/run_evals.ts",
      "evals/stage3/v1.ts", "evals/stage3/fixture.ts", "evals/stage3/run_evals.ts", "scripts/postgres-test-server.ts", "scripts/ingest-documents.ts", "scripts/import-sqlite-postgres.ts",
      ...readdirSync("src", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts")).map((file) => `src/${file.replaceAll("\\", "/")}`),
      ...readdirSync("knowledge/cleaner-sops").map((file) => `knowledge/cleaner-sops/${file}`),
      ...readdirSync("supabase/migrations").filter((file) => file.endsWith(".sql")).map((file) => `supabase/migrations/${file}`)].sort();
    const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return { version: 1, datasetVersion: DATASET_VERSION, datasetSha256: datasetHash(), goldenSetSha256: sha(JSON.stringify(GOLDEN_SET)),
      generatedAt: new Date().toISOString(), complete: true, mode: "scripted", database: "disposable-local-postgresql", synthetic: true,
      model: "scripted-replay", paidApiCalls: 0, tokens: null, chunks: fixture.chunks,
      evidence: "Scripted model choices/answers with real PostgreSQL, business tools and CPU retrieval. NOT live accuracy, refusal capability, inference latency or token efficiency.",
      source: { commit: git(["rev-parse", "HEAD"]), workingTreeDirty: git(["status", "--porcelain"]) !== "",
        inputSha256: Object.fromEntries(files.map((file) => [file, sha(readFileSync(file))])) },
      passed: Object.values(variants).every((variant) => variant.passed === variant.total && Object.values(variant.categories).every((category) => category.total > 0)) &&
        exactReplies === left.length && left.length === right.length,
      comparison: { messages: left.length, exactReplies }, variants };
  } finally {
    try { await fixture?.close(); }
    finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
  }
}

async function main() {
  const { values } = parseArgs({ options: { output: { type: "string" } } });
  const output = resolve(values.output ?? `data/evals/stage3/evaluation-${randomUUID()}.json`);
  mkdirSync(dirname(output), { recursive: true });
  const file = openSync(output, "wx", 0o600);
  try {
    const report = await runStage3Evals();
    writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
    for (const [mode, variant] of Object.entries(report.variants)) {
      for (const [category, result] of Object.entries(variant.categories)) console.log(`${mode} ${category}: ${result.passed}/${result.total}`);
      for (const row of variant.results.filter((row) => !row.passed)) console.error(`${mode} ${row.id}: ${row.failures.join("; ")}`);
    }
    console.log(`Exact replies: ${report.comparison.exactReplies}/${report.comparison.messages}. Paid API calls: 0.`);
    console.log(report.evidence);
    console.log(`Report: ${output}`);
    if (!report.passed) process.exitCode = 1;
  } catch {
    writeFileSync(file, JSON.stringify({ version: 1, complete: false, passed: false, mode: "scripted", error: "Execution failed; verify local Docker, model cache and fixture setup" }) + "\n");
    throw new Error("Stage 3 evaluation did not complete; no live provider fallback was attempted.");
  } finally { closeSync(file); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => { console.error("Stage 3 evaluation failed. Check arguments, unused output path, Docker and local fixture setup."); process.exitCode = 1; });
}
