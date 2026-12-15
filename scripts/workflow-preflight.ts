// Executor gate (CLAUDE.md): before a workflow step starts, prove which model
// will do it and that it is allowed. One real call per check. It prints PASS or
// FAIL and never prints a key.
//
//   node scripts/workflow-preflight.ts <1..7|all> [--model <id>] [--record <feature>]
//
// Session steps (1 to 4, 7) run in the active Claude Code session. Pass the
// session's own model id with --model; it must match config/workflow-executors.json.
// Preset steps (5, 6) call the OpenRouter preset and judge the model that really
// answered. --record appends each verdict to docs/features/<feature>/execution-log.md.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { judgeModel, loadSteps, openRouterKey, probePreset, type StepConfig } from "./lib/executors.ts";

type Result = { name: string; ok: boolean; detail: string; model?: string | null };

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

async function runStep(step: string, config: StepConfig, sessionModel: string | undefined, envFile: string | undefined): Promise<Result[]> {
  const results: Result[] = [];
  if (config.kind === "session") {
    if (!sessionModel) {
      results.push({ name: `Session model for step ${step}`, ok: false, detail: "pass the active session's model id with --model <id>" });
    } else {
      const verdict = judgeModel(step, config, sessionModel);
      results.push({ name: `Session model for step ${step}`, ok: verdict.ok, detail: verdict.detail, model: sessionModel });
    }
  } else {
    const { key, source } = openRouterKey(envFile);
    if (!key) {
      results.push({ name: "OpenRouter key", ok: false, detail: source });
    } else {
      const probe = await probePreset(config.preset!, key);
      results.push({ name: "OpenRouter key", ok: probe.ok, detail: source });
      if (probe.ok) {
        const verdict = judgeModel(step, config, probe.model);
        results.push({ name: `Preset ${config.preset}`, ok: verdict.ok, detail: verdict.detail, model: probe.model });
      } else {
        results.push({ name: `Preset ${config.preset}`, ok: false, detail: probe.detail });
      }
    }
  }
  if (step === "3") results.push(await checkPort(7979, "FigCraft app"));
  if (step === "6") results.push(checkCommand("Playwright", "pnpm", ["exec", "playwright", "--version"]));
  if (step === "7") {
    results.push(checkCommand("GitHub CLI", "gh", ["auth", "status"]));
    results.push(checkCommand("Docker daemon", "docker", ["info", "--format", "{{.ServerVersion}}"]));
  }
  return results;
}

/** Appends one verdict row to the feature's execution log, creating the table once. */
function record(feature: string, step: string, config: StepConfig, results: Result[]): void {
  const path = resolve(`docs/features/${feature}/execution-log.md`);
  if (!existsSync(path)) throw new Error(`No execution log at ${path}`);
  const heading = "## Step checks";
  let text = readFileSync(path, "utf8");
  if (!text.includes(heading)) {
    text = `${text.replace(/\s*$/, "\n")}\n${heading}\n\nVerified by \`scripts/workflow-preflight.ts\` before the step started.\n\n| Date | Step | Required | Model that answered | Result |\n| --- | --- | --- | --- | --- |\n`;
    writeFileSync(path, text);
  }
  const model = results.find((result) => result.model)?.model ?? "none";
  const required = config.kind === "preset" ? `${config.preset} (${config.allowedModels.join(", ") || "unpinned"})` : config.allowedModels.join(", ");
  const ok = results.every((result) => result.ok);
  appendFileSync(path, `| ${new Date().toISOString().slice(0, 16).replace("T", " ")} | ${step} ${config.name} | ${required} | ${model} | ${ok ? "PASS" : "FAIL"} |\n`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const valueOf = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const model = valueOf("--model");
  const feature = valueOf("--record");
  const envFile = valueOf("--env-file");
  const skip = new Set(["--model", "--record", "--env-file"].flatMap((name) => (args.indexOf(name) >= 0 ? [args.indexOf(name) + 1] : [])));
  const steps = args.filter((arg, index) => !arg.startsWith("--") && !skip.has(index));
  const all = loadSteps();
  const wanted = steps.length === 0 || steps[0] === "all" ? Object.keys(all) : steps;
  let failed = false;
  for (const step of wanted) {
    const config = all[step];
    if (!config) throw new Error(`Unknown step "${step}". Use 1 to 7 or all.`);
    console.log(`Step ${step}: ${config.name}`);
    const results = await runStep(step, config, model, envFile);
    for (const result of results) console.log(`  ${result.ok ? "PASS" : "FAIL"}  ${result.name}: ${result.detail}`);
    if (feature) record(feature, step, config, results);
    if (results.some((result) => !result.ok)) failed = true;
  }
  if (failed) {
    console.log("\nFAIL: do not start a failing step. Ask the user, and record any approved substitute in execution-log.md.");
    process.exitCode = 1;
  } else {
    console.log("\nPASS: every required executor answered with an allowed model.");
  }
}

await main();
