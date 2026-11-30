import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createAssistantTelemetry } from "./telemetry.ts";

let exporter: InMemorySpanExporter;
let provider: TracerProvider;
const env = { ASSISTANT_TELEMETRY: "1" };
beforeEach(() => {
  exporter = new InMemorySpanExporter();
  provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
});
afterEach(async () => { await provider.shutdown(); vi.unstubAllEnvs(); });
const field = (name: string, key: "input" | "output") => {
  const span = exporter.getFinishedSpans().find((span) => span.name === name)!;
  const value = span.attributes[`langfuse.observation.${key}`];
  return typeof value === "string" ? JSON.parse(value) : undefined;
};

it("does not capture IO without the explicit capability, even for a synthetic root", async () => {
  vi.stubEnv("ASSISTANT_TELEMETRY_DEMO_IO", "1");
  const telemetry = createAssistantTelemetry(provider, env);
  await telemetry.observe("assistant.request", { synthetic: true }, (scope) => {
    scope.recordDemoIO({ input: { text: "SYNTHETIC_PRIVATE_INPUT" }, output: { text: "SYNTHETIC_PRIVATE_OUTPUT" } });
  });
  expect(field("assistant.request", "input")).toBeUndefined();
  expect(field("assistant.request", "output")).toBeUndefined();
});

it("requires a synthetic root and does not let a child enable capture", async () => {
  const telemetry = createAssistantTelemetry(provider, env, { syntheticIO: true });
  await telemetry.observe("assistant.request", {}, (scope) => scope.observe("tool", { synthetic: true }, (tool) => {
    tool.recordDemoIO({ input: { text: "PRIVATE_LIVE_INPUT" }, output: { text: "PRIVATE_LIVE_OUTPUT" } });
  }));
  expect(field("tool", "input")).toBeUndefined();
  expect(field("tool", "output")).toBeUndefined();
});

it("captures a point-in-time snapshot and preserves it alongside outcome summaries", async () => {
  const telemetry = createAssistantTelemetry(provider, env, { syntheticIO: true });
  const messages = [{ role: "user", content: "Claim Unit 4." }];
  await telemetry.observe("assistant.request", { synthetic: true }, (scope) => scope.observe("tool", {}, (tool) => {
    tool.recordDemoIO({ input: { messages }, output: "Claimed Unit 4." });
    messages.push({ role: "assistant", content: "Later mutation" });
    tool.update({ status: "completed", outcome: "claim_created" });
    tool.update({ sourceCount: 0 });
  }));
  expect(field("Confirm claim: claim_created", "input")).toEqual({ messages: [{ role: "user", content: "Claim Unit 4." }] });
  expect(field("Confirm claim: claim_created", "output")).toEqual({ summary: { outcome: "claim_created" }, result: "Claimed Unit 4." });
});

it("redacts credentials and private contexts even in the detailed synthetic mode", async () => {
  vi.stubEnv("LANGFUSE_SECRET_KEY", "SYNTHETIC_KNOWN_SECRET");
  vi.stubEnv("SESSION_SECRET", "SYNTHETIC_SESSION_SECRET");
  const telemetry = createAssistantTelemetry(provider, env, { syntheticIO: true });
  await telemetry.observe("assistant.request", { synthetic: true }, (scope) => {
    scope.recordDemoIO({ input: { message: "Fixture text SYNTHETIC_KNOWN_SECRET sk-lf-foreign-token postgresql://fixture:password@localhost/db",
      password: "PRIVATE_PASSWORD", password_hash: "PRIVATE_HASH", apiKey: "PRIVATE_KEY", cookies: "PRIVATE_COOKIE",
      headers: { authorization: "PRIVATE_AUTH" }, db: { data: "PRIVATE_DATABASE" }, graphState: "PRIVATE_STATE", attachedFile: "PRIVATE_FILE" },
      output: { answer: "Synthetic reply", error: new Error("PRIVATE_STACK_AND_MESSAGE") } });
  });
  const attrs = JSON.stringify(exporter.getFinishedSpans()[0].attributes);
  expect(attrs).not.toMatch(/SYNTHETIC_KNOWN_SECRET|sk-lf-foreign|postgresql:\/\/|PRIVATE_/);
  expect(attrs).toContain("[REDACTED]");
  expect(field("assistant.request", "output")).toEqual({ answer: "Synthetic reply", error: { error: "Operation failed" } });
});

it("bounds oversized snapshots instead of exporting unbounded content", async () => {
  const telemetry = createAssistantTelemetry(provider, env, { syntheticIO: true });
  await telemetry.observe("assistant.request", { synthetic: true }, (scope) => scope.recordDemoIO({ input: "a".repeat(210_000) }));
  expect(field("assistant.request", "input")).toMatchObject({ truncated: true, characters: 210_002 });
  expect((field("assistant.request", "input") as { preview: string }).preview).toHaveLength(200_000);
});

it("does not fail or repeat business work when a debug snapshot cannot be serialized", async () => {
  const telemetry = createAssistantTelemetry(provider, env, { syntheticIO: true });
  const cycle: { self?: unknown } = {}; cycle.self = cycle;
  const work = vi.fn((scope) => { scope.recordDemoIO({ input: cycle }); return "Business result"; });
  expect(await telemetry.observe("assistant.request", { synthetic: true }, work)).toBe("Business result");
  expect(work).toHaveBeenCalledTimes(1);
  expect(field("assistant.request", "input")).toBeUndefined();
});

it("preserves business work when synthetic-root validation itself cannot read the metadata", async () => {
  const telemetry = createAssistantTelemetry(provider, env, { syntheticIO: true });
  const data = { get synthetic() { throw new Error("PRIVATE_METADATA_GETTER"); } };
  const work = vi.fn(() => "Business result");
  expect(await telemetry.observe("assistant.request", data, work)).toBe("Business result");
  expect(work).toHaveBeenCalledTimes(1);
});
