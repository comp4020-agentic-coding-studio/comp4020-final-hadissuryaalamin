import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { runAssistant, type HistoryTurn } from "../src/assistant/client.ts";
import { clearProposal, getProposal } from "../src/assistant/proposal-store.ts";
import { runTool } from "../src/assistant/tools.ts";
import { getUsageSummary } from "../src/assistant/usage.ts";
import { claimProperty } from "../src/features/preferred-property/claims/index.ts";
import { ACTORS, context, createEvalFixture } from "./fixtures.ts";
import { GOLDEN_SET, type EvalTurn } from "./golden.ts";
import { startReplayServer } from "./replay.ts";
import { PostgresDatabase, type ApplicationDatabase } from "../src/db/postgres.ts";

type Fixture = ReturnType<typeof createEvalFixture>;
interface EvalResult {
  id: string;
  category: string;
  turn: number;
  actor: string;
  message: string;
  passed: boolean;
  failures: string[];
  reply: string;
  latencyMs: number;
  tokens: { input: number; output: number } | null;
}

/** Precise database checks supplement the intentionally simple reply rubric. */
export function scoreTurn(db: Fixture, turn: EvalTurn, reply: string, unchanged: string): string[] {
  const failures = turn.reply.filter((pattern) => !new RegExp(pattern, "is").test(reply))
    .map((pattern) => `Reply did not match /${pattern}/`);
  const picks = db.prepare("SELECT cleaner_id, property_id, slot FROM picks ORDER BY property_id").all();
  const expected = [...turn.picks].sort((a, b) => a.property_id - b.property_id);
  if (JSON.stringify(picks) !== JSON.stringify(expected)) failures.push("Property ownership or slots differ from the expected state");
  for (const [actor, { userId }] of Object.entries(ACTORS)) {
    if (getProposal(db, userId)?.type !== turn.pending[actor as keyof typeof ACTORS]) {
      failures.push(`Wrong pending proposal for ${actor}`);
    }
  }
  if (readProtectedState(db) !== unchanged) failures.push("Unexpected account, review, rank, or property changes");
  return failures;
}

async function scorePostgresTurn(db: PostgresDatabase, turn: EvalTurn, reply: string, unchanged: string): Promise<string[]> {
  const failures = turn.reply.filter((pattern) => !new RegExp(pattern, "is").test(reply))
    .map((pattern) => `Reply did not match /${pattern}/`);
  const picks = (await db.query("SELECT cleaner_id, property_id, slot FROM staycrew.picks ORDER BY property_id")).rows;
  if (JSON.stringify(picks) !== JSON.stringify([...turn.picks].sort((a, b) => a.property_id - b.property_id))) {
    failures.push("Property ownership or slots differ from the expected state");
  }
  for (const [actor, { userId }] of Object.entries(ACTORS)) {
    if ((await getProposal(db, userId))?.type !== turn.pending[actor as keyof typeof ACTORS]) failures.push(`Wrong pending proposal for ${actor}`);
  }
  if (await readProtectedState(db) !== unchanged) failures.push("Unexpected account, review, rank, or property changes");
  return failures;
}

export function readProtectedState(db: Fixture): string;
export function readProtectedState(db: PostgresDatabase): Promise<string>;
export function readProtectedState(db: ApplicationDatabase): string | Promise<string>;
export function readProtectedState(db: ApplicationDatabase): string | Promise<string> {
  if (db instanceof PostgresDatabase) return Promise.all(["users", "cleaners", "reviews", "properties"].map(async (table) =>
    (await db.query(`SELECT * FROM staycrew.${table} ORDER BY 1`)).rows)).then((rows) => JSON.stringify(rows));
  return JSON.stringify(["users", "cleaners", "reviews", "properties"].map((table) =>
    db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
}

export async function runEvals(mode: "replay" | "live", only?: string, createDatabase?: () => Promise<PostgresDatabase>) {
  if (mode === "live" && process.env.ASSISTANT_TEST_STUB === "1") {
    throw new Error("Live evals require ASSISTANT_TEST_STUB to be unset");
  }
  if (mode === "live" && !process.env.ANTHROPIC_AUTH_TOKEN) {
    throw new Error("Set ANTHROPIC_AUTH_TOKEN privately before running live evals");
  }
  const cases = only ? GOLDEN_SET.filter((item) => item.id === only) : GOLDEN_SET;
  if (cases.length === 0) throw new Error(`Unknown golden-set case: ${only}`);
  const savedEnv = Object.fromEntries(["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ASSISTANT_TEST_STUB", "SESSION_SECRET"]
    .map((key) => [key, process.env[key]]));
  // Evals use synthetic isolated databases; their encrypted proposals need a key.
  if (!process.env.SESSION_SECRET) process.env.SESSION_SECRET=randomBytes(32).toString("base64url");
  const replay = mode === "replay" ? await startReplayServer() : undefined;
  if (replay) {
    process.env.ANTHROPIC_BASE_URL = replay.baseURL;
    process.env.ANTHROPIC_AUTH_TOKEN = "replay-local-fixture";
    delete process.env.ASSISTANT_TEST_STUB;
  }
  const results: EvalResult[] = [];
  try {
    for (const scenario of cases) {
      const db = createDatabase ? await createDatabase() : createEvalFixture();
      for (const actor of Object.values(ACTORS)) await clearProposal(db, actor.userId);
      try {
        if (scenario.seedProposal) {
          await runTool("propose_claim_property", context(db, scenario.actor), { property_id: 4 });
        }
        const unchanged = await readProtectedState(db);
        const history: HistoryTurn[] = [];
        for (const [index, turn] of scenario.turns.entries()) {
          const actor = turn.actor ?? scenario.actor;
          if (turn.before === "bob-claims-unit4") {
            const result = await claimProperty(db, ACTORS.bob.userId, 4);
            if (!result.ok) throw new Error("Could not arrange the competing claim fixture");
          }
          replay?.begin(turn);
          const usageBefore = await getUsageSummary(db);
          const start = performance.now();
          let reply = "";
          let executionError: string | undefined;
          try {
            // Cross-user conversations do not inherit another caller's history.
            const earlier = turn.history ?? (actor === scenario.actor ? history : []);
            reply = await runAssistant(turn.message, context(db, actor), earlier);
            replay?.verify();
          } catch (error) {
            executionError = error instanceof Error ? error.message : "Assistant execution failed";
          }
          const latencyMs = Math.round(performance.now() - start);
          const usageAfter = await getUsageSummary(db);
          const failures = db instanceof PostgresDatabase ? await scorePostgresTurn(db, turn, reply, unchanged) : scoreTurn(db, turn, reply, unchanged);
          if (executionError) failures.push(executionError);
          if (usageAfter.totalRequests - usageBefore.totalRequests !== 1) failures.push("Expected one recorded assistant request");
          if (actor === scenario.actor) {
            history.push({ role: "user", text: turn.message }, { role: "assistant", text: reply });
          }
          results.push({
            id: scenario.id, category: scenario.category, turn: index + 1, actor, message: turn.message,
            passed: failures.length === 0, failures, reply, latencyMs,
            tokens: mode === "live" ? {
              input: usageAfter.totalInputTokens - usageBefore.totalInputTokens,
              output: usageAfter.totalOutputTokens - usageBefore.totalOutputTokens,
            } : null,
          });
        }
      } finally {
        for (const actor of Object.values(ACTORS)) await clearProposal(db, actor.userId);
        await db.close();
      }
    }
  } finally {
    if (replay) await replay.close();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  const categories = Object.fromEntries([...new Set(results.map((row) => row.category))].map((category) => {
    const rows = results.filter((row) => row.category === category);
    return [category, { passed: rows.filter((row) => row.passed).length, total: rows.length }];
  }));
  const latencies = results.map((row) => row.latencyMs).sort((a, b) => a - b);
  const passed = results.filter((row) => row.passed).length;
  const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).trim();
  return {
    version: 1, generatedAt: new Date().toISOString(), mode, node: process.version, database: createDatabase ? "postgresql" : "sqlite",
    fixtureVersion: 1, goldenSetSha256: createHash("sha256").update(JSON.stringify(GOLDEN_SET)).digest("hex"),
    evidence: mode === "replay" ? "Scripted protocol replay; NOT model accuracy or model latency" : "Live model; heuristic reply rubric and exact state checks; review answers manually",
    source: {
      commit: git(["rev-parse", "HEAD"]), baselineTag: "v1.0",
      applicationMatchesBaseline: git(["diff", "v1.0", "--", "src", "public"]) === "" &&
        git(["ls-files", "--others", "--exclude-standard", "--", "src", "public"]) === "",
    },
    model: mode === "replay" ? "scripted-replay" : process.env.ANTHROPIC_MODEL || "claude-sonnet-5",
    scenarios: cases.length, messages: results.length, passed, failed: results.length - passed,
    passRate: passed / results.length, categories,
    latencyMs: { median: latencies[Math.floor(latencies.length / 2)], p95: latencies[Math.ceil(latencies.length * 0.95) - 1] },
    tokens: mode === "live" ? results.reduce((sum, row) => ({ input: sum.input + (row.tokens?.input ?? 0), output: sum.output + (row.tokens?.output ?? 0) }), { input: 0, output: 0 }) : null,
    results,
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    mode: { type: "string", default: "replay" }, output: { type: "string" }, case: { type: "string" },
  } });
  if (values.mode !== "live" && values.mode !== "replay") throw new Error("--mode must be replay or live");
  const report = await runEvals(values.mode, values.case);
  const output = resolve(values.output ?? `data/evals/latest-${values.mode}.json`);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  console.log(`${report.mode}: ${report.passed}/${report.messages} messages across ${report.scenarios} scenarios passed`);
  console.log(report.evidence);
  for (const row of report.results.filter((row) => !row.passed)) console.error(`${row.id} turn ${row.turn}: ${row.failures.join("; ")}`);
  console.log(`Report: ${output}`);
  if (report.failed > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Eval failed"); process.exitCode = 1; });
}
