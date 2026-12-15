// Shared executor checks for the workflow gate (CLAUDE.md "Executor gate").
// A check passes only when the model that actually answers is on the step's
// allowed list. A step with an empty list is UNPINNED and fails until someone
// decides which model it may use. Keys are read, never printed.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type StepConfig = {
  name: string;
  kind: "session" | "preset";
  preset?: string;
  allowedModels: string[];
  needs?: string[];
};

export function loadSteps(): Record<string, StepConfig> {
  return JSON.parse(readFileSync(resolve("config/workflow-executors.json"), "utf8")).steps;
}

/** `claude-opus-*` matches `claude-opus-5-5`. A plain string must match exactly. */
export function modelAllowed(model: string, allowed: readonly string[]): boolean {
  return allowed.some((pattern) => (pattern.endsWith("*") ? model.startsWith(pattern.slice(0, -1)) : model === pattern));
}

export function openRouterKey(envFileArg?: string): { key: string | null; source: string } {
  if (process.env.OPENROUTER_API_KEY) return { key: process.env.OPENROUTER_API_KEY, source: "environment" };
  const candidates = [envFileArg, process.env.OPENROUTER_ENV_FILE, "data/tooling/openrouter.env", "openrouter.env"].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    const path = resolve(candidate);
    if (!existsSync(path)) continue;
    const key = readFileSync(path, "utf8").match(/^\s*OPENROUTER_API_KEY\s*=\s*(\S+)\s*$/m)?.[1];
    return key ? { key, source: path } : { key: null, source: `${path} has no OPENROUTER_API_KEY entry` };
  }
  return { key: null, source: "no OPENROUTER_API_KEY and no openrouter.env found" };
}

export type ProbeResult = { ok: boolean; model: string | null; detail: string };

/** One tiny completion through the preset. Returns the model that answered. */
export async function probePreset(preset: string, key: string): Promise<ProbeResult> {
  try {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: preset, max_tokens: 8, messages: [{ role: "user", content: "Reply with: ok" }] }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await response.json().catch(() => ({}))) as { model?: string; error?: { message?: string } };
    if (!response.ok) return { ok: false, model: null, detail: `HTTP ${response.status} ${body.error?.message ?? ""}`.trim() };
    return { ok: true, model: body.model ?? null, detail: "answered" };
  } catch (error) {
    return { ok: false, model: null, detail: error instanceof Error ? error.name : "failed" };
  }
}

export type StepVerdict = { ok: boolean; model: string | null; detail: string };

/** Judges one actual model against a step's allowed list. */
export function judgeModel(step: string, config: StepConfig, model: string | null): StepVerdict {
  if (!model) return { ok: false, model, detail: "no model identified" };
  if (config.allowedModels.length === 0) {
    return { ok: false, model, detail: `UNPINNED: ${model} answered, but step ${step} has no allowed model in config/workflow-executors.json. Ask the user which model it may use.` };
  }
  return modelAllowed(model, config.allowedModels)
    ? { ok: true, model, detail: `${model} is allowed for step ${step}` }
    : { ok: false, model, detail: `${model} is not allowed for step ${step} (allowed: ${config.allowedModels.join(", ")})` };
}
