// Runs one bounded task through the OpenRouter execute preset using Codex
// (CLAUDE.md step 5). The primary harness owns the worktree and verifies the
// result; this only launches the delegate. The key is loaded from the env file
// and is never printed.
//
//   node scripts/run-executor.ts <prompt-file> [--preset @preset/coding-execute] [--env-file path]

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string): string => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const promptFile = args.find((arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--"));
if (!promptFile) {
  console.error("Usage: node scripts/run-executor.ts <prompt-file> [--preset name] [--env-file path]");
  process.exit(2);
}

const envFile = resolve(flag("--env-file", "data/tooling/openrouter.env"));
const preset = flag("--preset", "@preset/coding-execute");
if (!existsSync(envFile)) {
  console.error(`Missing ${envFile}. Run scripts/workflow-preflight.ts 5 first.`);
  process.exit(1);
}
const key = readFileSync(envFile, "utf8").match(/^\s*OPENROUTER_API_KEY\s*=\s*(\S+)\s*$/m)?.[1];
if (!key) {
  console.error("OPENROUTER_API_KEY is not set in the env file.");
  process.exit(1);
}

const provider = '{name="OpenRouter",base_url="https://openrouter.ai/api/v1",env_key="OPENROUTER_API_KEY",wire_api="responses"}';
const child = spawn(
  "codex",
  [
    "exec", "--skip-git-repo-check", "-s", "workspace-write",
    "-c", `model_providers.openrouter=${provider}`, "-c", "model_provider=openrouter", "-m", preset,
    "-",
  ],
  { env: { ...process.env, OPENROUTER_API_KEY: key }, stdio: ["pipe", "inherit", "inherit"], shell: process.platform === "win32" },
);
child.stdin.end(readFileSync(resolve(promptFile), "utf8"));
child.once("exit", (code) => process.exit(code ?? 1));
