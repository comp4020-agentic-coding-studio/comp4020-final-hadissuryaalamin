// Executor gate (CLAUDE.md): proves the model, preset or tool a workflow step
// requires can really be called before that step starts. It makes one real
// call per check and prints PASS or FAIL. It never prints a key.
//
//   node scripts/workflow-preflight.ts <3|5|6|7|all> [--env-file path]
//
// The OpenRouter key is read from OPENROUTER_API_KEY or from an env file
// (`--env-file`, OPENROUTER_ENV_FILE, or data/tooling/openrouter.env, then ./openrouter.env). Only the key name
// and its presence are reported.

import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createConnection } from "node:net";
import { resolve } from "node:path";

type Result = { name: string; ok: boolean; detail: string };

const PRESETS = {
  execute: "@preset/coding-execute",
  review: "@preset/ui-design-review",
} as const;

function parseEnvFile(path: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith("#")) continue;
    values[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return values;
}

function openRouterKey(envFileArg: string | undefined): { key: string | null; source: string } {
  if (process.env.OPENROUTER_API_KEY) return { key: process.env.OPENROUTER_API_KEY, source: "environment" };
  const candidates = [envFileArg, process.env.OPENROUTER_ENV_FILE, "data/tooling/openrouter.env", "openrouter.env"].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    const path = resolve(candidate);
    if (!existsSync(path)) continue;
    const key = parseEnvFile(path).OPENROUTER_API_KEY;
    if (key) return { key, source: path };
    return { key: null, source: `${path} has no OPENROUTER_API_KEY entry` };
  }
  return { key: null, source: "no OPENROUTER_API_KEY and no openrouter.env found" };
}

async function checkOpenRouterKey(envFileArg: string | undefined): Promise<Result[]> {
  const { key, source } = openRouterKey(envFileArg);
  if (!key) return [{ name: "OpenRouter key", ok: false, detail: source }];
  try {
    const response = await fetch("https://openrouter.ai/api/v1/auth/key", {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    return [{ name: "OpenRouter key", ok: response.ok, detail: `${source}, HTTP ${response.status}` }];
  } catch (error) {
    return [{ name: "OpenRouter key", ok: false, detail: `${source}, ${error instanceof Error ? error.name : "failed"}` }];
  }
}

/** One tiny completion through the preset proves the preset exists and answers. */
async function checkPreset(preset: string, envFileArg: string | undefined): Promise<Result> {
  const { key } = openRouterKey(envFileArg);
  const name = `OpenRouter preset ${preset}`;
  if (!key) return { name, ok: false, detail: "no key, cannot call the preset" };
  try {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: preset, max_tokens: 8, messages: [{ role: "user", content: "Reply with: ok" }] }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await response.json().catch(() => ({}))) as { model?: string; error?: { message?: string } };
    if (!response.ok) return { name, ok: false, detail: `HTTP ${response.status} ${body.error?.message ?? ""}`.trim() };
    return { name, ok: true, detail: `answered by ${body.model ?? "unknown model"}` };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.name : "failed" };
  }
}

function checkPort(port: number, name: string): Promise<Result> {
  return new Promise((done) => {
    const socket = createConnection({ host: "127.0.0.1", port, timeout: 3000 });
    socket.once("connect", () => { socket.destroy(); done({ name, ok: true, detail: `127.0.0.1:${port} accepts connections` }); });
    socket.once("timeout", () => { socket.destroy(); done({ name, ok: false, detail: `127.0.0.1:${port} timed out` }); });
    socket.once("error", () => done({ name, ok: false, detail: `nothing listens on 127.0.0.1:${port}` }));
  });
}

function checkCommand(name: string, command: string, args: string[]): Result {
  try {
    const output = execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).trim().split(/\r?\n/)[0];
    return { name, ok: true, detail: output.slice(0, 80) };
  } catch (error) {
    const stderr = (error as { stderr?: Buffer | string }).stderr?.toString().trim().split(/\r?\n/)[0];
    return { name, ok: false, detail: (stderr || `${command} failed`).slice(0, 120) };
  }
}

async function runStep(step: string, envFileArg: string | undefined): Promise<Result[]> {
  switch (step) {
    case "3": // Mockup: FigCraft must be open and reachable.
      return [await checkPort(7979, "FigCraft app")];
    case "5": // Execution: the OpenRouter execute preset.
      return [...(await checkOpenRouterKey(envFileArg)), await checkPreset(PRESETS.execute, envFileArg)];
    case "6": // Visual review: the review preset and a browser test runner.
      return [
        ...(await checkOpenRouterKey(envFileArg)),
        await checkPreset(PRESETS.review, envFileArg),
        checkCommand("Playwright", "pnpm", ["exec", "playwright", "--version"]),
      ];
    case "7": // Final review: GitHub access, and Docker for the PostgreSQL suites.
      return [checkCommand("GitHub CLI", "gh", ["auth", "status"]), checkCommand("Docker daemon", "docker", ["info", "--format", "{{.ServerVersion}}"])];
    default:
      throw new Error(`Unknown step "${step}". Use 3, 5, 6, 7 or all.`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const envFileIndex = args.indexOf("--env-file");
  const envFile = envFileIndex >= 0 ? args[envFileIndex + 1] : undefined;
  const steps = args.filter((arg, index) => !arg.startsWith("--") && (envFileIndex < 0 || index !== envFileIndex + 1));
  const wanted = steps.length === 0 || steps[0] === "all" ? ["3", "5", "6", "7"] : steps;
  let failed = false;
  for (const step of wanted) {
    console.log(`Step ${step}`);
    for (const result of await runStep(step, envFile)) {
      console.log(`  ${result.ok ? "PASS" : "FAIL"}  ${result.name}: ${result.detail}`);
      if (!result.ok) failed = true;
    }
  }
  if (failed) {
    console.log("\nFAIL: do not start a failing step. Ask the user, and record any approved substitute in execution-log.md.");
    process.exitCode = 1;
  } else {
    console.log("\nPASS: every required executor answered.");
  }
}

await main();
