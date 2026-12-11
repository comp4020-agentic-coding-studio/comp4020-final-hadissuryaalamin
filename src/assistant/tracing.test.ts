import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LangfuseGeneration, LangfuseSpan, LangfuseTool } from "@langfuse/tracing";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { context, createEvalFixture } from "../../evals/fixtures.ts";
import { PostgresDatabase } from "../db/postgres.ts";
import { getProposal } from "./proposal-store.ts";
import { getUsageSummary } from "./usage.ts";
import { runAssistant } from "./client.ts";
import { createAssistantTelemetry } from "./telemetry.ts";

const { createMock, embedMock, relevanceMock } = vi.hoisted(() => ({ createMock: vi.fn(), embedMock: vi.fn(), relevanceMock: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({ default: vi.fn(function () { return { messages: { create: createMock } }; }) }));
vi.mock("../rag/embeddings.ts", async (original) => ({ ...await original<typeof import("../rag/embeddings.ts")>(), embed: embedMock }));
vi.mock("../rag/relevance.ts", async (original) => ({ ...await original<typeof import("../rag/relevance.ts")>(), relevanceScores: relevanceMock }));

let exporter: InMemorySpanExporter;
let provider: TracerProvider;
let telemetry: ReturnType<typeof createAssistantTelemetry>;
const privateText = "SYNTHETIC_PRIVATE_SENTINEL";
const chunk = { id: 7, property_id: null, scope: "general", source: "Lost and Found SOP", fictional: true,
  chunk_index: 1, chunk_text: privateText, similarity: 0.9 };
const text = (value = "Done.") => ({ content: [{ type: "text", text: value }], usage: { input_tokens: 10, output_tokens: 5 } });
const tool = (name: string, input = {}) => ({ content: [{ type: "tool_use", id: "fixture-call", name, input }], usage: { input_tokens: 10, output_tokens: 5 } });
const metadata = (span: ReadableSpan, key: string) => {
  const value = span.attributes[`langfuse.observation.metadata.${key}`];
  return typeof value === "string" ? JSON.parse(value) : undefined;
};

async function spans() { await provider.forceFlush(); return exporter.getFinishedSpans(); }

function sopDatabase() {
  const db = new PostgresDatabase("postgresql://fixture:unused@127.0.0.1/unused");
  // Keep the real retrieval function; only its IO is scripted in this unit test.
  const rows = (values: object[] = []) => ({ rows: values, rowCount: values.length, command: "SELECT", oid: 0, fields: [] });
  const query = vi.spyOn(db, "query").mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows())
    .mockResolvedValueOnce(rows([{ allowed: 1 }])).mockResolvedValueOnce(rows([chunk])).mockResolvedValueOnce(rows());
  return { db, query };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SESSION_SECRET", "tracing-synthetic-session");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("RAG_LOCAL_DEBUG", "0");
  vi.stubEnv("ASSISTANT_TEST_STUB", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("ANTHROPIC_BASE_URL", undefined);
  vi.stubEnv("ANTHROPIC_MODEL", "scripted-replay");
  vi.stubEnv("LANGSMITH_TRACING", "false");
  vi.stubEnv("LANGCHAIN_TRACING_V2", "false");
  exporter = new InMemorySpanExporter();
  provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  embedMock.mockResolvedValue(Array(384).fill(1));
  relevanceMock.mockResolvedValue([1]);
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await provider.shutdown(); });

for (const implementation of ["legacy", "langgraph"]) {
  it(`traces real ${implementation} SOP control flow, numeric evidence and final citation validation`, async () => {
    vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
    const { db, query } = sopDatabase();
    try {
      createMock.mockResolvedValueOnce(tool("search_manuals", { query: privateText }))
        .mockResolvedValueOnce(text("Notify the Admin. From: Lost and Found SOP [chunk 7]."));
      const onSources = vi.fn();
      expect(await runAssistant(privateText, { db, userId: 2, role: "cleaner", telemetry,
        attachedFile: { name: privateText, content: privateText } }, [{ role: "user", text: privateText }], onSources))
        .toBe("Notify the Admin.");
      expect(onSources).toHaveBeenCalledExactlyOnceWith([{ id: 7, source: chunk.source, fictional: true, chunk_text: privateText }]);
      const recorded = await spans();
      const root = recorded.find((span) => span.name === "assistant.request")!;
      const search = recorded.find((span) => span.name === "retrieval")!;
      const dispatched = recorded.find((span) => span.name === "tool")!;
      const final = recorded.find((span) => span.name === "finalize")!;
      expect(recorded).toHaveLength(6);
      expect(new Set(recorded.map((span) => span.spanContext().traceId)).size).toBe(1);
      expect(search.parentSpanContext?.spanId).toBe(dispatched.spanContext().spanId);
      expect(dispatched.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
      expect(metadata(root, "channel")).toBe("web");
      expect(metadata(root, "orchestration")).toBe(implementation);
      expect(metadata(dispatched, "toolName")).toBe("search_manuals");
      expect(metadata(search, "retrievedChunks")).toEqual([{ id: 7, similarity: 0.9, relevance: 1 }]);
      expect(metadata(final, "citationStatus")).toBe("valid");
      expect(metadata(final, "sourceCount")).toBe(1);
      const generations = recorded.filter((span) => span.name === "call_model");
      expect(generations.every((span) => span.attributes["langfuse.observation.model.name"] === "scripted-replay")).toBe(true);
      expect(generations.map((span) => JSON.parse(span.attributes["langfuse.observation.usage_details"] as string)))
        .toEqual([{ input: 10, output: 5 }, { input: 10, output: 5 }]);
      expect(query.mock.calls.filter(([sql]) => sql.startsWith("INSERT INTO staycrew.assistant_usage")))
        .toEqual([[expect.any(String), [2, 20, 10]]]);
      expect(JSON.stringify(recorded.map((span) => ({ attributes: span.attributes, events: span.events })))).not.toContain(privateText);
    } finally { await db.close(); }
  });

  it(`keeps ${implementation} proposal and confirmation separate when telemetry fails after a committed claim`, async () => {
    vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
    const db = createEvalFixture();
    try {
      createMock.mockResolvedValueOnce(tool("propose_claim_property", { property_id: 4 })).mockResolvedValueOnce(text("Confirm Unit 4?"));
      await runAssistant("Claim Unit 4.", { ...context(db, "alice"), telemetry });
      expect(db.prepare("SELECT cleaner_id FROM picks WHERE property_id=4").get()).toBeUndefined();
      expect(getProposal(db, 2)?.type).toBe("claim_property");
      const first = (await spans()).find((span) => span.name === "assistant.request")!;
      exporter.reset();
      vi.spyOn(LangfuseTool.prototype, "update").mockImplementation(() => { throw new Error(privateText); });
      vi.spyOn(LangfuseGeneration.prototype, "update").mockImplementation(() => { throw new Error(privateText); });
      createMock.mockResolvedValueOnce(tool("execute_pending_action")).mockRejectedValueOnce(new Error(privateText));
      await expect(runAssistant("Yes, confirm Unit 4.", { ...context(db, "alice"), telemetry }))
        .rejects.toThrow("Could not reach the assistant right now.");
      expect(createMock).toHaveBeenCalledTimes(4);
      expect(db.prepare("SELECT cleaner_id FROM picks WHERE property_id=4").get()).toEqual({ cleaner_id: 2 });
      expect(getProposal(db, 2)).toBeUndefined();
      expect(getUsageSummary(db)).toMatchObject({ totalRequests: 2, totalInputTokens: 30, totalOutputTokens: 15 });
      const recorded = await spans();
      const root = recorded.find((span) => span.name === "assistant.request")!;
      expect(root.spanContext().traceId).not.toBe(first.spanContext().traceId);
      expect(metadata(root, "status")).toBe("error");
      expect(recorded.filter((span) => span.name === "call_model")).toHaveLength(2);
      expect(recorded.some((span) => span.name === "finalize")).toBe(false);
      expect(JSON.stringify(recorded.map((span) => ({ attributes: span.attributes, events: span.events })))).not.toContain(privateText);
    } finally { db.close(); }
  });

  it(`rejects historical citations without current ${implementation} evidence`, async () => {
    vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
    const db = createEvalFixture();
    try {
      // A current citation without retrieved evidence must fail closed, not trigger the callback.
      createMock.mockResolvedValueOnce(text("Invented answer. From: Private SOP [chunk 999]."));
      const onSources = vi.fn(() => { throw new Error(privateText); });
      expect(await runAssistant("Repeat a prior citation.", { ...context(db, "alice"), telemetry }, [], onSources))
        .toContain("no relevant permitted document source");
      expect(onSources).not.toHaveBeenCalled();
      const final = (await spans()).find((span) => span.name === "finalize")!;
      expect(metadata(final, "citationStatus")).toBe("no_evidence");
      expect(getUsageSummary(db).totalRequests).toBe(1);
    } finally { db.close(); }
  });

  it.each(["invalid-citation", "callback-error"])(`records ${implementation} finalization outcome for %s without changing usage`, async (failure) => {
    vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
    const { db, query } = sopDatabase();
    try {
      createMock.mockResolvedValueOnce(tool("search_manuals", { query: "Guest wallet procedure" }))
        .mockResolvedValueOnce(text(`Notify the Admin. From: Lost and Found SOP [chunk ${failure === "invalid-citation" ? 999 : 7}].`));
      const onSources = vi.fn(() => { throw new Error(privateText); });
      const result = runAssistant("Guest wallet procedure?", { db, role: "cleaner", userId: 2, telemetry }, [], onSources);
      if (failure === "callback-error") {
        await expect(result).rejects.toThrow("Could not reach the assistant right now.");
        expect(onSources).toHaveBeenCalledTimes(1);
      } else {
        await expect(result).resolves.toContain("properly sourced manual answer");
        expect(onSources).not.toHaveBeenCalled();
      }
      const recorded = await spans();
      const final = recorded.find((span) => span.name === "finalize")!;
      expect(metadata(final, "citationStatus")).toBe(failure === "invalid-citation" ? "invalid" : "valid");
      if (failure === "callback-error") expect(metadata(final, "status")).toBe("error");
      expect(query.mock.calls.filter(([sql]) => sql.startsWith("INSERT INTO staycrew.assistant_usage")))
        .toEqual([[expect.any(String), [2, 20, 10]]]);
      expect(JSON.stringify(recorded.map((span) => ({ attributes: span.attributes, events: span.events })))).not.toContain(privateText);
    } finally { await db.close(); }
  });

  it(`records ${implementation} unavailable retrieval as a returned status`, async () => {
    vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
    const db = createEvalFixture();
    try {
      createMock.mockResolvedValueOnce(tool("search_manuals", { query: "Guest wallet procedure" })).mockResolvedValueOnce(text("I don't know."));
      expect(await runAssistant("Guest wallet procedure?", { ...context(db, "alice"), telemetry })).toContain("no relevant permitted document source");
      const recorded = await spans();
      expect(metadata(recorded.find((span) => span.name === "retrieval")!, "status")).toBe("unavailable");
      expect(metadata(recorded.find((span) => span.name === "tool")!, "status")).toBe("unavailable");
      expect(getUsageSummary(db).totalRequests).toBe(1);
    } finally { db.close(); }
  });

  it(`does not capture ${implementation} account passwords or staged hashes`, async () => {
    vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
    vi.stubEnv("ANTHROPIC_MODEL", privateText);
    const db = createEvalFixture();
    try {
      createMock.mockResolvedValueOnce(tool("propose_create_cleaner", { username: "synthetic-new-cleaner", password: privateText }))
        .mockResolvedValueOnce(text("Confirm the new cleaner account?"));
      await runAssistant(privateText, { ...context(db, "admin"), telemetry });
      const proposal = getProposal(db, 1)!;
      const data = proposal.data as { rows: { passwordHash: string }[] };
      expect(proposal.type).toBe("create_cleaners");
      const observations = await spans();
      expect(observations.filter((span) => span.name === "call_model")
        .every((span) => span.attributes["langfuse.observation.model.name"] === "other")).toBe(true);
      const recorded = JSON.stringify(observations.map((span) => ({ name: span.name, attributes: span.attributes, events: span.events })));
      expect(recorded).not.toContain(privateText);
      expect(recorded).not.toContain(data.rows[0].passwordHash);
      expect(db.prepare("SELECT * FROM users WHERE username='synthetic-new-cleaner'").get()).toBeUndefined();
    } finally { db.close(); }
  });

  it(`does not repeat ${implementation} writes when span creation or ending fails`, async () => {
    vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
    const db = createEvalFixture();
    try {
      createMock.mockResolvedValueOnce(tool("propose_claim_property", { property_id: 4 })).mockResolvedValueOnce(text("Confirm Unit 4?"));
      await runAssistant("Claim Unit 4.", { ...context(db, "alice"), telemetry });
      const tracer = provider.getTracer("langfuse-sdk");
      const start = tracer.startSpan.bind(tracer);
      vi.spyOn(tracer, "startSpan").mockImplementation((...args) => {
        const span = start(...args);
        const end = span.end.bind(span);
        vi.spyOn(span, "end").mockImplementation((...endArgs) => { end(...endArgs); throw new Error(privateText); });
        return span;
      });
      createMock.mockResolvedValueOnce(tool("execute_pending_action")).mockResolvedValueOnce(text("Claimed Unit 4."));
      expect(await runAssistant("Yes, confirm Unit 4.", { ...context(db, "alice"), telemetry })).toBe("Claimed Unit 4.");
      expect(db.prepare("SELECT count(*) AS count FROM picks WHERE property_id=4 AND cleaner_id=2").get()).toEqual({ count: 1 });
      expect(getProposal(db, 2)).toBeUndefined();
      vi.spyOn(provider, "getTracer").mockImplementation(() => { throw new Error(privateText); });
      createMock.mockResolvedValueOnce(tool("get_my_status")).mockResolvedValueOnce(text("Your current status."));
      expect(await runAssistant("Show my status.", { ...context(db, "alice"), telemetry })).toBe("Your current status.");
      expect(createMock).toHaveBeenCalledTimes(6);
      expect(getUsageSummary(db)).toMatchObject({ totalRequests: 3, totalInputTokens: 60, totalOutputTokens: 30 });
    } finally { db.close(); }
  });
}
