import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ROOT_CONTEXT, type Span } from "@opentelemetry/api";
import { LangfuseSpan } from "@langfuse/tracing";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createAssistantTelemetry } from "./telemetry.ts";

let exporter: InMemorySpanExporter;
let provider: TracerProvider;

beforeEach(() => {
  exporter = new InMemorySpanExporter();
  provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await provider.shutdown();
});

it.each([undefined, "0", "false", "invalid"])("records nothing without explicit opt-in (%s)", async (flag) => {
  const getTracer = vi.spyOn(provider, "getTracer");
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: flag });
  const work = vi.fn(() => "unchanged reply");
  expect(await telemetry.observe("assistant.request", { synthetic: true }, work)).toBe("unchanged reply");
  expect(work).toHaveBeenCalledTimes(1);
  expect(getTracer).not.toHaveBeenCalled();
  expect(exporter.getFinishedSpans()).toEqual([]);
});

it("uses the default environment flag but never constructs a provider from credentials", async () => {
  vi.stubEnv("ASSISTANT_TELEMETRY", "1");
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", "synthetic-public-key");
  vi.stubEnv("LANGFUSE_SECRET_KEY", "synthetic-secret-key");
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network is forbidden"));
  const work = vi.fn(() => "reply");
  await expect(createAssistantTelemetry().observe("assistant.request", {}, work)).resolves.toBe("reply");
  await createAssistantTelemetry(provider).observe("assistant.request", { synthetic: true }, () => {});
  await provider.forceFlush();
  expect(work).toHaveBeenCalledTimes(1);
  expect(exporter.getFinishedSpans()).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
});

it("records a synthetic SOP trace with explicit nesting, generation usage and no raw content", async () => {
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  const reply = await telemetry.observe("assistant.request", {
    channel: "web", role: "cleaner", orchestration: "langgraph", synthetic: true,
    inputTokens: 999, message: "SYNTHETIC_PRIVATE_WALLET_QUESTION",
  }, async (request) => {
    await request.observe("call_model", {}, (generation) => generation.update({ inputTokens: 10, outputTokens: 5 }));
    await request.observe("tool", { input: { query: "SYNTHETIC_PRIVATE_QUERY" } }, async (tool) => {
      await tool.observe("retrieval", { status: "ok", sourceCount: 2, chunks: ["SYNTHETIC_PRIVATE_EXCERPT"] }, () => {});
    });
    await request.observe("call_model", { inputTokens: 15, outputTokens: 7 }, () => "SYNTHETIC_PRIVATE_MODEL_REPLY");
    return request.observe("finalize", { sourceCount: 1 }, () => "Notify the Admin.");
  });
  await provider.forceFlush();
  const spans = exporter.getFinishedSpans();
  const root = spans.find((span) => span.name === "assistant.request")!;
  const tool = spans.find((span) => span.name === "tool")!;
  const retrieval = spans.find((span) => span.name === "retrieval")!;
  expect(reply).toBe("Notify the Admin.");
  expect(spans).toHaveLength(6);
  expect(root.parentSpanContext).toBeUndefined();
  expect(retrieval.parentSpanContext?.spanId).toBe(tool.spanContext().spanId);
  for (const span of spans.filter((span) => span !== root && span !== retrieval)) {
    expect(span.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
  }
  expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
  expect(spans.every((span) => span.duration[0] >= 0 && span.duration[1] >= 0)).toBe(true);
  expect(spans.every((span) => span.events.length === 0)).toBe(true);
  const generations = spans.filter((span) => span.name === "call_model");
  expect(generations.map((span) => JSON.parse(span.attributes["langfuse.observation.usage_details"] as string)))
    .toEqual([{ input: 10, output: 5 }, { input: 15, output: 7 }]);
  expect(root.attributes["langfuse.observation.usage_details"]).toBeUndefined();
  expect(retrieval.attributes["langfuse.observation.type"]).toBe("retriever");
  expect(root.attributes["langfuse.observation.metadata.channel"]).toBe('"web"');
  expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain("SYNTHETIC_PRIVATE");
});

it("drops passwords, proposal state, attachments and unsafe updates before reaching the SDK", async () => {
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  const secret = "SYNTHETIC_SECRET_SENTINEL";
  await telemetry.observe("assistant.request", {
    synthetic: true, password: secret, passwordHash: secret, cookies: secret,
    credentials: secret, graphState: { messages: [secret] },
    attachedFile: { name: secret, content: secret }, proposal: { data: secret },
    input: secret, output: secret, metadata: { anything: secret },
  }, (scope) => {
    scope.update({ status: secret, sourceCount: { nested: secret } });
    scope.update({ sourceCount: 3, sessionId: secret, error: new Error(secret) });
    return secret;
  });
  await provider.forceFlush();
  const [span] = exporter.getFinishedSpans();
  expect(span.attributes["langfuse.observation.metadata.synthetic"]).toBe("true");
  expect(span.attributes["langfuse.observation.metadata.sourceCount"]).toBe("3");
  expect(Object.keys(span.attributes).sort()).toEqual([
    "langfuse.observation.metadata.sourceCount", "langfuse.observation.metadata.synthetic", "langfuse.observation.type",
  ]);
  expect(JSON.stringify(span.attributes)).not.toContain(secret);
  expect(span.events).toEqual([]);
});

it.each([-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1])("drops invalid usage metrics (%s)", async (tokens) => {
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  await telemetry.observe("call_model", {}, (scope) => scope.update({ inputTokens: tokens }));
  await provider.forceFlush();
  expect(exporter.getFinishedSpans()[0].attributes["langfuse.observation.usage_details"]).toBeUndefined();
});

it("records only bounded numeric retrieval evidence, stripping text from each chunk", async () => {
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  const secret = "SYNTHETIC_PRIVATE_CHUNK_TEXT";
  await telemetry.observe("retrieval", { status: "ok", retrievedChunks: [
    { id: 7, similarity: 0.9, relevance: 1, chunk_text: secret, source: secret, password: secret },
  ] }, () => {});
  await provider.forceFlush();
  const [span] = exporter.getFinishedSpans();
  expect(JSON.parse(span.attributes["langfuse.observation.metadata.retrievedChunks"] as string))
    .toEqual([{ id: 7, similarity: 0.9, relevance: 1 }]);
  expect(JSON.stringify(span.attributes)).not.toContain(secret);
});

it("keeps concurrent requests and a later claim confirmation in separate traces", async () => {
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  const first = telemetry.observe("assistant.request", { channel: "web", synthetic: true }, async (scope) => {
    await barrier;
    return scope.observe("tool", {}, () => "Proposal staged.");
  });
  const second = telemetry.observe("assistant.request", { channel: "slack", synthetic: true }, async (scope) => {
    release();
    await Promise.resolve();
    return scope.observe("tool", {}, () => "SOP retrieved.");
  });
  expect(await Promise.all([first, second])).toEqual(["Proposal staged.", "SOP retrieved."]);
  await telemetry.observe("assistant.request", { channel: "web", synthetic: true },
    (scope) => scope.observe("tool", {}, () => "Claim confirmed."));
  await provider.forceFlush();
  const spans = exporter.getFinishedSpans();
  const roots = spans.filter((span) => span.name === "assistant.request");
  expect(roots).toHaveLength(3);
  expect(new Set(roots.map((span) => span.spanContext().traceId)).size).toBe(3);
  for (const root of roots) {
    const children = spans.filter((span) => span.parentSpanContext?.spanId === root.spanContext().spanId);
    expect(children).toHaveLength(1);
    expect(children[0].spanContext().traceId).toBe(root.spanContext().traceId);
  }
});

it("preserves the exact business error, records a fixed status and never retries work", async () => {
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  const error = new Error("SYNTHETIC_PRIVATE_PROVIDER_OR_DATABASE_FAILURE");
  const work = vi.fn(() => { throw error; });
  await expect(telemetry.observe("tool", {}, work)).rejects.toBe(error);
  await provider.forceFlush();
  const [span] = exporter.getFinishedSpans();
  expect(work).toHaveBeenCalledTimes(1);
  expect(span.attributes["langfuse.observation.level"]).toBe("ERROR");
  expect(span.attributes["langfuse.observation.status_message"]).toBe("Operation failed");
  expect(span.events).toEqual([]);
  expect(JSON.stringify(span.attributes)).not.toContain(error.message);
});

it("runs nested work once when provider initialization fails", async () => {
  vi.spyOn(provider, "getTracer").mockImplementation(() => { throw new Error("SYNTHETIC_PRIVATE_INIT_FAILURE"); });
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  const work = vi.fn(() => "Proposal staged.");
  await expect(telemetry.observe("assistant.request", {}, (scope) => scope.observe("tool", {}, work)))
    .resolves.toBe("Proposal staged.");
  expect(work).toHaveBeenCalledTimes(1);
  expect(provider.getTracer).toHaveBeenCalledTimes(1);
});

it("keeps results and errors when span updates or ending fail", async () => {
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  const fakeSpan = {
    spanContext: () => ({ traceId: "1".repeat(32), spanId: "2".repeat(16), traceFlags: 1 }),
    setAttributes: vi.fn(), end: vi.fn(() => { throw new Error("SYNTHETIC_PRIVATE_END_FAILURE"); }),
  } as unknown as Span;
  const tracer = provider.getTracer("fixture");
  const start = vi.spyOn(tracer, "startSpan").mockReturnValue(fakeSpan);
  vi.spyOn(provider, "getTracer").mockReturnValue(tracer);
  vi.spyOn(LangfuseSpan.prototype, "update").mockImplementation(() => { throw new Error("SYNTHETIC_PRIVATE_UPDATE_FAILURE"); });
  const work = vi.fn((scope) => { scope.update({ sourceCount: 1 }); return "Claim committed."; });
  await expect(telemetry.observe("assistant.request", {}, work)).resolves.toBe("Claim committed.");
  const error = new Error("Business failure");
  await expect(telemetry.observe("assistant.request", {}, () => { throw error; })).rejects.toBe(error);
  expect(work).toHaveBeenCalledTimes(1);
  expect(start.mock.calls[0][2]).toBe(ROOT_CONTEXT);
  expect(fakeSpan.end).toHaveBeenCalledTimes(2);
});

it("does not record arbitrary observation names supplied at runtime", async () => {
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  await expect(telemetry.observe("SYNTHETIC_PRIVATE_NAME" as "tool", {}, () => "reply")).resolves.toBe("reply");
  await provider.forceFlush();
  expect(exporter.getFinishedSpans()).toEqual([]);
});
