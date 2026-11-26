import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { runEvals } from "../run_evals.ts";

/** Free protocol comparison; the frozen runner creates fresh synthetic fixtures per scenario. */
export async function compareOrchestrations(only?: string) {
  const keys = ["ASSISTANT_ORCHESTRATION", "LANGSMITH_TRACING", "LANGCHAIN_TRACING_V2"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const variants: Record<string, Awaited<ReturnType<typeof runEvals>>> = {};
  try {
    process.env.LANGSMITH_TRACING = "false";
    process.env.LANGCHAIN_TRACING_V2 = "false";
    for (const implementation of ["legacy", "langgraph"]) {
      process.env.ASSISTANT_ORCHESTRATION = implementation;
      variants[implementation] = await runEvals("replay", only);
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  const legacy = variants.legacy;
  const langgraph = variants.langgraph;
  const turns = legacy.results.map((left, index) => {
    const right = langgraph.results[index];
    return {
      id: left.id, turn: left.turn,
      sameCase: left.id === right?.id && left.turn === right?.turn,
      sameReply: left.reply === right?.reply,
      bothContractsPassed: left.passed && right?.passed === true,
    };
  });
  const sameInputs = legacy.goldenSetSha256 === langgraph.goldenSetSha256 && legacy.messages === langgraph.messages;
  const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const files = [
    "package.json", "pnpm-lock.yaml", "src/assistant/client.ts", "src/assistant/graph.ts", "src/assistant/limits.ts",
    "src/assistant/tools.ts", "src/assistant/proposals.ts", "src/assistant/usage.ts", "src/rag/answers.ts", "src/rag/search.ts",
    "evals/fixtures.ts", "evals/golden.ts", "evals/replay.ts", "evals/run_evals.ts", "evals/stage2/run_comparison.ts",
  ];
  return {
    version: 1, generatedAt: new Date().toISOString(), mode: "scripted-protocol-comparison",
    evidence: "Synthetic SQLite fixtures and loopback scripted model responses. NOT live accuracy, inference latency or token efficiency.",
    source: {
      commit: git(["rev-parse", "HEAD"]), workingTreeDirty: git(["status", "--porcelain"]) !== "",
      inputSha256: Object.fromEntries(files.map((file) => [file, createHash("sha256").update(readFileSync(file)).digest("hex")])),
    },
    passed: sameInputs && turns.every((turn) => turn.sameCase && turn.sameReply && turn.bothContractsPassed),
    comparison: { sameInputs, messages: turns.length, exactReplies: turns.filter((turn) => turn.sameReply).length, turns },
    variants,
    paidApiCalls: 0,
  };
}

async function main() {
  const { values } = parseArgs({ options: { output: { type: "string" } } });
  const report = await compareOrchestrations();
  const output = resolve(values.output ?? `data/evals/stage2/replay-comparison-${randomUUID()}.json`);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log(`Stage 2: ${report.comparison.exactReplies}/${report.comparison.messages} exact replies; contracts ${report.passed ? "passed" : "failed"}`);
  console.log(report.evidence);
  console.log(`Report: ${output}`);
  if (!report.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Stage 2 comparison failed"); process.exitCode = 1; });
}
