// Runs one bounded task through the OpenRouter execute preset using Claude Code
// itself, headless (CLAUDE.md step 5). Claude Code stays the one harness: the
// child process only points its model endpoint at OpenRouter. The primary
// session owns the worktree and verifies the result. The key is loaded from
// the env file into the child's environment and is never printed.
//
//   node scripts/run-executor.ts <prompt-file> [--preset @preset/coding-execute]
//        [--env-file path] [--max-turns 80]

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { judgeModel, loadSteps, probePreset } from "./lib/executors.ts";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string): string => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const promptFile = args.find((arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--"));
if (!promptFile) {
  console.error("Usage: node scripts/run-executor.ts <prompt-file> [--preset name] [--env-file path] [--max-turns n]");
  process.exit(2);
}

const envFile = resolve(flag("--env-file", "data/tooling/openrouter.env"));
const preset = flag("--preset", "@preset/coding-execute");
const maxTurns = flag("--max-turns", "80");
if (!existsSync(envFile)) {
  console.error(`Missing ${envFile}. Run scripts/workflow-preflight.ts 5 first.`);
  process.exit(1);
}
const key = readFileSync(envFile, "utf8").match(/^\s*OPENROUTER_API_KEY\s*=\s*(\S+)\s*$/m)?.[1];
if (!key) {
  console.error("OPENROUTER_API_KEY is not set in the env file.");
  process.exit(1);
}

// The gate: the preset must answer with a model that step 5 allows. An
// unpinned step or a model off the list stops the run before any work starts.
const stepKey = flag("--step", "5");
const stepConfig = loadSteps()[stepKey];
if (!stepConfig || stepConfig.preset !== preset) {
  console.error(`Step ${stepKey} is not configured for preset ${preset} in config/workflow-executors.json.`);
  process.exit(1);
}
const probe = await probePreset(preset, key);
const verdict = judgeModel(stepKey, stepConfig, probe.ok ? probe.model : null);
if (!verdict.ok) {
  console.error(`Executor gate FAIL: ${probe.ok ? verdict.detail : probe.detail}`);
  process.exit(1);
}
console.error(`Executor gate PASS: ${verdict.detail}`);

const child = spawn(
  "claude",
  [
    "-p",
    "--model", preset,
    "--permission-mode", "acceptEdits",
    "--allowedTools", "Read,Edit,Write,Glob,Grep,Bash(pnpm:*),Bash(node:*),Bash(git status:*),Bash(git diff:*)",
    "--max-turns", maxTurns,
    "--strict-mcp-config",
    "--output-format", "text",
  ],
  {
    // Only the child sees the OpenRouter endpoint and key. An empty
    // ANTHROPIC_API_KEY stops another credential taking precedence.
    env: { ...process.env, ANTHROPIC_BASE_URL: "https://openrouter.ai/api", ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_API_KEY: "" },
    stdio: ["pipe", "inherit", "inherit"],
  },
);
child.stdin.end(readFileSync(resolve(promptFile), "utf8"));
child.once("error", (error) => { console.error(`Could not start claude: ${error.message}`); process.exit(1); });
child.once("exit", (code) => process.exit(code ?? 1));
