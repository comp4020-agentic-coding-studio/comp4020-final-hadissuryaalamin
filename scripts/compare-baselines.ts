import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, parseEnv } from "node:util";
import { GOLDEN_SET } from "../evals/golden.ts";
import { createEvalFixture } from "../evals/fixtures.ts";
import { runEvals } from "../evals/run_evals.ts";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { createSqliteBackup } from "./sqlite-backup.ts";
import { importSqliteToPostgres, IMPORT_TABLES } from "./import-sqlite-postgres.ts";
import { startPostgresTestServer } from "./postgres-test-server.ts";

const HARNESS = "8bd9c2866b1c375d3ac318516e406996e292dbbe";
const V1 = "fcada1f5129d3d4b60697dbc3a7e5639b365b138";
const GOLDEN_SHA = "e786bcd3d6d2aea1014fcbaa2c0393cc558fdfe87945a03ba2c570da528e4eed";
const MODEL = "claude-sonnet-5";
type Report = Awaited<ReturnType<typeof runEvals>>;
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const estimatedCost = (tokens: { input: number; output: number }) => (tokens.input * 2 + tokens.output * 10) / 1_000_000;

/** A between-scenario estimate, not a provider-enforced billing cap. */
export function checkBudget(budget: number, spent: number) {
  if (!Number.isFinite(budget) || budget < 0.5 || budget > 2) throw new Error("Approved estimated budget must be US$0.50–2.00");
  if (spent + 0.5 > budget) throw new Error("Stopped before the next scenario: estimated budget reserve reached");
}

function snapshot(directory: string) {
  assert.equal(git("rev-parse", "v1.0"), V1);
  assert.equal(git("diff", V1, HARNESS, "--", "src", "public"), "", "Historical harness changed v1 runtime");
  const paths = ["src", "public", "evals", "package.json", "pnpm-lock.yaml"];
  const archive = join(directory, "v1.tar");
  writeFileSync(archive, execFileSync("git", ["-c", "core.autocrlf=false", "archive", HARNESS, "--", ...paths], { maxBuffer: 20_000_000 }));
  const target = join(directory, "v1");
  mkdirSync(target);
  execFileSync("tar", ["-xf", archive, "-C", target]);
  // Verify every extracted file against Git, including the frozen scoring harness.
  for (const entry of git("ls-tree", "-r", HARNESS, "--", ...paths).split("\n")) {
    const [metadata, file] = entry.split("\t");
    const bytes = readFileSync(join(target, file));
    const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    assert.equal(blob, metadata.split(" ")[2], `Snapshot mismatch: ${file}`);
  }
  return target;
}

function summarize(reports: Report[]) {
  const results = reports.flatMap((report) => report.results);
  const latencies = results.map((row) => row.latencyMs).sort((a, b) => a - b);
  const passed = results.filter((row) => row.passed).length;
  const tokens = results.reduce((sum, row) => ({ input: sum.input + (row.tokens?.input ?? 0), output: sum.output + (row.tokens?.output ?? 0) }), { input: 0, output: 0 });
  return {
    scenarios: reports.length, messages: results.length, passed, failed: results.length - passed,
    passRate: results.length ? passed / results.length : null,
    categories: Object.fromEntries([...new Set(results.map((row) => row.category))].map((category) => {
      const rows = results.filter((row) => row.category === category);
      return [category, { passed: rows.filter((row) => row.passed).length, total: rows.length }];
    })),
    latencyMs: { median: latencies[Math.floor(latencies.length / 2)] ?? null, p95: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null },
    tokens, estimatedUsd: estimatedCost(tokens), results,
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    mode: { type: "string", default: "prepare" }, "approve-paid": { type: "boolean", default: false },
    "budget-usd": { type: "string" }, "self-check": { type: "boolean", default: false },
  } });
  if (values["self-check"]) {
    for (const budget of [NaN, Infinity, -1, 0, 0.49, 2.01]) assert.throws(() => checkBudget(budget, 0));
    assert.throws(() => checkBudget(2, 1.51));
    checkBudget(2, 1.5);
    assert.equal(estimatedCost({ input: 100_000, output: 10_000 }), 0.3);
    assert.equal(summarize([]).messages, 0);
    console.log("Budget and empty-checkpoint self-checks passed; no API calls or Docker use.");
    return;
  }
  const mode = values.mode;
  if (mode !== "prepare" && mode !== "replay" && mode !== "live") throw new Error("Use --mode prepare, replay, or live");
  const budget = Number(values["budget-usd"]);
  if (mode === "live") {
    if (!values["approve-paid"]) throw new Error("Live mode requires explicit paid-run approval (--approve-paid)");
    checkBudget(budget, 0);
  }
  assert.equal(digest(JSON.stringify(GOLDEN_SET)), GOLDEN_SHA);
  assert.equal(GOLDEN_SET.length, 22);
  assert.equal(GOLDEN_SET.reduce((sum, item) => sum + item.turns.length, 0), 28);
  const runtimePaths = ["src", "public", "evals/fixtures.ts", "evals/golden.ts", "evals/run_evals.ts", "evals/replay.ts", "supabase/migrations"];
  assert.equal(git("diff", "HEAD", "--", ...runtimePaths), "", "Commit runtime changes before comparing baselines");
  assert.equal(git("ls-files", "--others", "--exclude-standard", "--", ...runtimePaths), "", "Untracked runtime files require review");
  const directory = resolve("data", "evals", `comparison-${mode}-${randomUUID()}`);
  mkdirSync(directory, { recursive: true });
  const historical = snapshot(directory);
  const original = await import(pathToFileURL(join(historical, "evals/run_evals.ts")).href) as { runEvals: typeof runEvals };
  const golden = await import(pathToFileURL(join(historical, "evals/golden.ts")).href) as { GOLDEN_SET: unknown };
  assert.equal(digest(JSON.stringify(golden.GOLDEN_SET)), GOLDEN_SHA);

  // Never inherit production database, Slack, course gateway, or test credentials.
  for (const name of Object.keys(process.env)) {
    if (/^(DATABASE_|IMPORT_|SLACK_|ANTHROPIC_|ASSISTANT_TEST_STUB$|VERCEL$|POSTGRES_TEST_URL$)/.test(name)) delete process.env[name];
  }
  process.env.SESSION_SECRET = randomBytes(32).toString("base64url");
  process.env.DB_PATH = join(directory, "unused-safety.db");
  process.env.ANTHROPIC_MODEL = MODEL;
  if (mode === "live") {
    const providers = parseEnv(readFileSync("data/production-setup/providers.env", "utf8"));
    if (!providers.ANTHROPIC_AUTH_TOKEN) throw new Error("Private personal Anthropic credential is missing");
    process.env.ANTHROPIC_AUTH_TOKEN = providers.ANTHROPIC_AUTH_TOKEN;
  }
  const reports: Record<string, Report[]> = { v1: [], migrated: [] };
  const provenance = {
    originalRuntimeCommit: V1, originalHarnessCommit: HARNESS, originalSnapshotVerified: true,
    migratedRuntimeCommit: git("rev-parse", "HEAD"), migratedRuntimeMatchesCommit: true,
    runnerSha256: digest(readFileSync(new URL(import.meta.url))), goldenSetSha256: GOLDEN_SHA,
  };
  const checkpoint = (complete: boolean) => {
    const variants = Object.fromEntries(Object.entries(reports).map(([name, rows]) => [name, summarize(rows)]));
    writeFileSync(join(directory, "comparison.json"), JSON.stringify({
      version: 1, generatedAt: new Date().toISOString(), complete, mode, model: mode === "live" ? MODEL : "scripted-replay",
      node: process.version, provenance, variants, approvedEstimatedBudgetUsd: mode === "live" ? budget : null,
      pricing: { inputPerMillionUsd: 2, outputPerMillionUsd: 10, source: "https://platform.claude.com/docs/en/about-claude/pricing" },
      evidence: "Frozen heuristic reply rubric and exact state checks. Review live replies manually. Prepare mode compares SQLite only; replay/live compare v1 SQLite and migrated PostgreSQL. No hosted data or Slack transport.",
      estimatedTotalUsd: Object.values(variants).reduce((sum, row) => sum + row.estimatedUsd, 0),
    }, null, 2) + "\n", { mode: 0o600 });
  };
  checkpoint(false);
  console.log(`Reports: ${directory}`);
  let server: Awaited<ReturnType<typeof startPostgresTestServer>> | undefined;
  let owner: PostgresDatabase | undefined;
  let factory: (() => Promise<PostgresDatabase>) | undefined;
  try {
    if (mode !== "prepare") {
      // Only this newly created disposable server can be passed to the importer.
      server = await startPostgresTestServer();
      const url = new URL(server.url);
      assert.equal(url.hostname, "127.0.0.1");
      assert.equal(url.pathname, "/staycrew_test");
      owner = new PostgresDatabase(server.url);
      await owner.query("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS");
      for (const file of readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort()) {
        await owner.transaction(async (client) => { await client.query(readFileSync(join("supabase/migrations", file), "utf8")); });
      }
      const password = randomBytes(24).toString("hex");
      await owner.query(`CREATE ROLE staycrew_test_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT staycrew_backend TO staycrew_test_runtime`);
      url.username = "staycrew_test_runtime";
      url.password = password;
      const fixture = createEvalFixture();
      try { await fixture.backup(join(directory, "fixture.db")); } finally { fixture.close(); }
      const backup = await createSqliteBackup({ source: join(directory, "fixture.db"), output: join(directory, "snapshot.db"), sourceLabel: "synthetic-live-eval-fixture" });
      factory = async () => {
        await owner!.query("TRUNCATE staycrew.pending_proposals, staycrew.slack_jobs");
        await owner!.query(`TRUNCATE ${IMPORT_TABLES.map((table) => `staycrew.${table.name}`).join(", ")} RESTART IDENTITY CASCADE`);
        await importSqliteToPostgres({ source: backup.output, manifest: backup.manifestPath, target: owner! });
        return new PostgresDatabase(url.toString());
      };
    }
    for (const variant of ["v1", "migrated"] as const) {
      for (const scenario of GOLDEN_SET) {
        const spent = Object.values(reports).reduce((sum, rows) => sum + summarize(rows).estimatedUsd, 0);
        if (mode === "live") checkBudget(budget, spent);
        const report = await (variant === "v1" ? original.runEvals : runEvals)(mode === "live" ? "live" : "replay", scenario.id, variant === "migrated" ? factory : undefined);
        // Historical harness runs inside today's checkout; replace its cwd-derived metadata.
        report.source = { commit: variant === "v1" ? V1 : provenance.migratedRuntimeCommit, baselineTag: "v1.0", applicationMatchesBaseline: variant === "v1" };
        report.database = variant === "migrated" && factory ? "postgresql" : "sqlite";
        reports[variant].push(report);
        writeFileSync(join(directory, `${variant}-${scenario.id}.json`), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
        checkpoint(false);
        console.log(`${variant}: ${scenario.id}: ${report.passed}/${report.messages}; estimated total US$${(spent + estimatedCost(report.tokens ?? { input: 0, output: 0 })).toFixed(4)}`);
        if (mode === "live" && report.results.some((row) => !row.tokens || row.tokens.input <= 0 || row.failures.some((failure) => !failure.startsWith("Reply did not match") && !failure.startsWith("Wrong pending") && !failure.startsWith("Property ownership")))) {
          throw new Error("Stopped for execution/state failure or unrecorded token usage; inspect checkpoint before approving another run");
        }
      }
    }
    checkpoint(true);
    if (Object.values(reports).some((rows) => summarize(rows).failed > 0)) process.exitCode = 1;
  } finally {
    await owner?.close();
    await server?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(process.env.ANTHROPIC_AUTH_TOKEN ? "Comparison stopped. Check the saved reports and local Docker/credential setup; secret-bearing errors are suppressed." : error instanceof Error ? error.message : "Comparison failed");
    process.exitCode = 1;
  });
}
