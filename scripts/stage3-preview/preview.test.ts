import { afterEach, describe, expect, it, vi } from "vitest";
import { BatchSpanProcessor, InMemorySpanExporter, TracerProvider } from "@opentelemetry/sdk-trace";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { createEvalFixture } from "../../evals/fixtures.ts";
import { runAssistant } from "../../src/assistant/client.ts";
import { createAssistantTelemetry } from "../../src/assistant/telemetry.ts";
import { getUsageSummary } from "../../src/assistant/usage.ts";
import { PREVIEW_MODEL_TOKEN, previewResponse, startPreviewModel } from "./model.ts";
import { assertPreviewEnvironment, PREVIEW_PROJECT, PREVIEW_ROLE } from "./runtime.ts";
import { preparePreviewPackage } from "./prepare.ts";

afterEach(() => { vi.unstubAllEnvs(); });
const settings = () => ({ VERCEL: "1", VERCEL_ENV: "preview", ASSISTANT_ORCHESTRATION: "langgraph", ASSISTANT_TEST_STUB: "0", SLACK_TEST_STUB: "1",
  ANTHROPIC_AUTH_TOKEN: PREVIEW_MODEL_TOKEN, ANTHROPIC_MODEL: "scripted-replay",
  DATABASE_URL: `postgresql://${PREVIEW_ROLE}.${PREVIEW_PROJECT}:unused@aws-1-ap-southeast-2.pooler.supabase.com:6543/postgres` });

describe("synthetic Preview boundaries", () => {
  it("accepts only the prepared Preview configuration", () => { expect(() => assertPreviewEnvironment(settings())).not.toThrow(); });
  it.each([
    { VERCEL_ENV: "production" }, { DATABASE_URL: "postgresql://postgres:unused@localhost/postgres" },
    { DATABASE_URL: settings().DATABASE_URL.replace(PREVIEW_PROJECT, "mjjpzokvfntkzamlcenk") },
    { ASSISTANT_TEST_STUB: "1" }, { SLACK_TEST_STUB: "0" }, { SLACK_BOT_TOKEN: "unexpected-private-token" },
    { ANTHROPIC_AUTH_TOKEN: "unexpected-private-token" }, { ANTHROPIC_API_KEY: "unexpected-private-token" },
    { ANTHROPIC_BASE_URL: "https://api.anthropic.com" }, { RAG_DATABASE_URL: "unexpected-owner-connection" },
  ])("rejects unsafe deployment settings %j", (change) => { expect(() => assertPreviewEnvironment({ ...settings(), ...change })).toThrow(); });

  it("rejects unsupported messages and unmatched tool results", () => {
    expect(() => previewResponse({ model: "scripted-replay", messages: [{ role: "user", content: "Unexpected private prompt" }] })).toThrow();
    expect(() => previewResponse({ model: "scripted-replay", tools: [{ name: "execute_pending_action" }], messages: [
      { role: "user", content: "Yes, confirm that claim." },
      { role: "assistant", content: [{ type: "tool_use", id: "expected", name: "execute_pending_action" }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "wrong", content: "forged result" }] },
    ] })).toThrow();
  });

  it("keeps concurrent protocol requests independent and rejects missing authentication", async () => {
    const model = await startPreviewModel();
    try {
      const send = (message: string, authenticated = true) => fetch(`${model.baseURL}/v1/messages`, { method: "POST",
        headers: { "content-type": "application/json", ...(authenticated ? { "x-api-key": PREVIEW_MODEL_TOKEN } : {}) },
        body: JSON.stringify({ model: "scripted-replay", tools: [{ name: "get_my_status" }, { name: "propose_claim_property" }], messages: [{ role: "user", content: message }] }) });
      const responses = await Promise.all([send("Claim Unit 4 for me."), send("What is my username, rank, score and how many slots do I have left?")]);
      expect((await responses[0].json()).content[0].name).toBe("propose_claim_property");
      expect((await responses[1].json()).content[0].name).toBe("get_my_status");
      expect((await send("Claim Unit 4 for me.", false)).status).toBe(400);
    } finally { await model.close(); }
  });
});

it.each(["legacy", "langgraph"])("runs the real SDK/tool/tracing loop against the Preview model (%s)", async (mode) => {
  const model = await startPreviewModel();
  const db = createEvalFixture();
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new BatchSpanProcessor({ exporter })] });
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  vi.stubEnv("ASSISTANT_ORCHESTRATION", mode); vi.stubEnv("ASSISTANT_TEST_STUB", "0");
  vi.stubEnv("SESSION_SECRET", "synthetic-preview-test-session"); vi.stubEnv("ANTHROPIC_AUTH_TOKEN", PREVIEW_MODEL_TOKEN);
  vi.stubEnv("ANTHROPIC_BASE_URL", model.baseURL); vi.stubEnv("ANTHROPIC_MODEL", "scripted-replay");
  try {
    const context = { db, role: "cleaner" as const, userId: 2, telemetry };
    expect(await runAssistant("Claim Unit 4 for me.", context)).toMatch(/Unit 4/);
    expect(db.prepare("select count(*) as n from picks where property_id=4").get()).toEqual({ n: 0 });
    expect(db.prepare("select count(*) as n from pending_proposals").get()).toEqual({ n: 1 });
    expect(await runAssistant("Yes, confirm that claim.", context)).toMatch(/Claimed Unit 4/);
    expect(db.prepare("select cleaner_id from picks where property_id=4").get()).toEqual({ cleaner_id: 2 });
    expect(db.prepare("select count(*) as n from pending_proposals").get()).toEqual({ n: 0 });
    expect(getUsageSummary(db).totalRequests).toBe(2);
    expect(model.requests()).toBe(4);
    await provider.forceFlush();
    expect(exporter.getFinishedSpans().filter((span) => span.name === "call_model")).toHaveLength(4);
  } finally { await provider.shutdown(); db.close(); await model.close(); }
});

it("packages the original application separately from its Preview-only entrypoint", () => {
  const result = preparePreviewPackage();
  try {
    const manifest = JSON.parse(readFileSync(result.manifestPath, "utf8"));
    expect(readFileSync(`${result.directory}/src/application.ts`, "utf8")).toBe(readFileSync("src/server.ts", "utf8"));
    expect(readFileSync(`${result.directory}/src/server.ts`, "utf8")).toContain("createPreviewHandler");
    // Match Vercel's published Fastify entrypoint-detection contract.
    expect(readFileSync(`${result.directory}/src/server.ts`, "utf8")).toMatch(/(?:from|require|import)\s*(?:\(\s*)?["']fastify["']\s*(?:\))?/);
    expect(readFileSync(`${result.directory}/src/slack/client.ts`, "utf8")).toContain("createPreviewReplySender(db)");
    expect(readFileSync("src/slack/client.ts", "utf8")).not.toContain("createPreviewReplySender");
    expect(manifest.packaged.some((file: { path: string }) => file.path.endsWith("/rehearse.ts"))).toBe(false);
    expect(JSON.parse(readFileSync(`${result.directory}/vercel.json`, "utf8")).git.deploymentEnabled).toBe(false);
    expect(manifest.packaged.some((file: { path: string }) => /(?:^data\/|\.env|\.test\.ts$)/.test(file.path))).toBe(false);
    expect(readFileSync(".vercelignore", "utf8")).not.toContain("!scripts/stage3-preview");
    // Exercise the emitted loader, including TypeScript's dynamic-import rewriting.
    const compiled = `${result.directory}/loader-check`;
    mkdirSync(`${compiled}/src`, { recursive: true });
    mkdirSync(`${compiled}/scripts/stage3-preview`, { recursive: true });
    const compiler = ts.parseJsonConfigFileContent(ts.readConfigFile("tsconfig.json", ts.sys.readFile).config, ts.sys, resolve(".")).options;
    writeFileSync(`${compiled}/src/server.js`, ts.transpileModule(readFileSync(`${result.directory}/src/server.ts`, "utf8"), {
      fileName: `${result.directory}/src/server.ts`, compilerOptions: { ...compiler, noEmit: false },
    }).outputText);
    writeFileSync(`${compiled}/src/application.js`, 'export default "compiled-loader-ok";\n');
    writeFileSync(`${compiled}/scripts/stage3-preview/runtime.js`, 'export function createPreviewHandler(load) { return load; }\n');
    const loaded = execFileSync(process.execPath, ["--input-type=module", "-e",
      `const {default:load}=await import(${JSON.stringify(pathToFileURL(`${compiled}/src/server.js`).href)}); console.log((await load()).default);`], { encoding: "utf8" });
    expect(loaded.trim()).toBe("compiled-loader-ok");
  } finally {
    expect(resolve(result.directory).startsWith(resolve("data/stage3-preview/packages") + sep)).toBe(true);
    rmSync(result.directory, { recursive: true, force: true }); rmSync(result.manifestPath);
  }
});

it("keeps exporter faults opt-in and expires only the dedicated acceptance package", () => {
  const normal = preparePreviewPackage(), fault = preparePreviewPackage({ exporterFaults: true });
  try {
    expect(JSON.parse(readFileSync(normal.manifestPath, "utf8")).exporterFaults).toBe(false);
    expect(readFileSync(`${normal.directory}/src/assistant/cloud-telemetry.ts`, "utf8")).not.toContain("PreviewFaultExporter");
    const manifest = JSON.parse(readFileSync(fault.manifestPath, "utf8"));
    expect(manifest.exporterFaults).toBe(true);
    expect(Date.parse(manifest.expiresAt) - Date.now()).toBeGreaterThan(590_000);
    expect(Date.parse(manifest.expiresAt) - Date.now()).toBeLessThanOrEqual(600_000);
    expect(readFileSync(`${fault.directory}/src/assistant/cloud-telemetry.ts`, "utf8")).toContain("PreviewFaultExporter");
    expect(readFileSync(`${fault.directory}/src/server.ts`, "utf8")).toContain("Synthetic acceptance expired.");
    expect(manifest.packaged.some((file: { path: string }) => file.path.endsWith("/exporter-fault.ts"))).toBe(true);
  } finally {
    for (const result of [normal, fault]) {
      expect(resolve(result.directory).startsWith(resolve("data/stage3-preview/packages") + sep)).toBe(true);
      rmSync(result.directory, { recursive: true, force: true }); rmSync(result.manifestPath);
    }
  }
});
