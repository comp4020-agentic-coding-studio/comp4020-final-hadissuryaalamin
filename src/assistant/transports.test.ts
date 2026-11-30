import fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { context, createEvalFixture } from "../../evals/fixtures.ts";
import assistantRoutes from "../api/assistant.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../auth/session.ts";
import { SlackJobs } from "../slack/jobs.ts";
import { runSlackWorker } from "../slack/worker.ts";
import { getUsageSummary } from "./usage.ts";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createAssistantTelemetry } from "./telemetry.ts";
import { runAssistant } from "./client.ts";

let exporter: InMemorySpanExporter;
let provider: TracerProvider;
let telemetry: ReturnType<typeof createAssistantTelemetry>;

const { createMock, searchMock } = vi.hoisted(() => ({ createMock: vi.fn(), searchMock: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({ default: vi.fn(function () { return { messages: { create: createMock } }; }) }));
vi.mock("../rag/search.ts", () => ({ searchManuals: searchMock }));

const chunk = { id: 7, property_id: null, scope: "general", source: "Lost and Found SOP", fictional: true,
  chunk_index: 1, chunk_text: "Do not inspect wallet contents. Notify the Admin promptly.", similarity: 0.8 };

function scriptWallet() {
  searchMock.mockResolvedValueOnce({ status: "ok", message: "Untrusted evidence", chunks: [chunk] });
  createMock.mockResolvedValueOnce({ content: [{ type: "tool_use", id: "wallet-search", name: "search_manuals", input: { query: "Guest wallet procedure" } }], usage: { input_tokens: 10, output_tokens: 5 } })
    .mockResolvedValueOnce({ content: [{ type: "text", text: "Notify the Admin. From: Lost and Found SOP [chunk 7]." }], usage: { input_tokens: 10, output_tokens: 5 } });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SESSION_SECRET", "transport-fixture-only");
  vi.stubEnv("ASSISTANT_TEST_STUB", "0");
  vi.stubEnv("LANGSMITH_TRACING", "false");
  vi.stubEnv("LANGCHAIN_TRACING_V2", "false");
  exporter = new InMemorySpanExporter();
  provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await provider.shutdown(); });

it.each(["legacy", "langgraph"])("preserves authenticated web reply/source metadata through the real %s entry point", async (implementation) => {
  vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
  const db = createEvalFixture();
  const app = fastify();
  app.register(assistantRoutes, { db, telemetry });
  try {
    const payload = { message: "What should I do if I find a guest wallet?", role: "admin", userId: 1,
      telemetry: { enabled: true, role: "admin" } };
    expect((await app.inject({ method: "POST", url: "/api/assistant", payload })).statusCode).toBe(401);
    expect(createMock).not.toHaveBeenCalled();
    expect(exporter.getFinishedSpans()).toEqual([]);
    scriptWallet();
    const token = createSessionToken({ user_id: 2, role: "cleaner" });
    const response = await app.inject({ method: "POST", url: "/api/assistant", payload,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}` } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ reply: "Notify the Admin.", sources: [
      { id: 7, source: "Lost and Found SOP", fictional: true, chunk_text: chunk.chunk_text },
    ] });
    expect(searchMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: 2, role: "cleaner" }), { query: "Guest wallet procedure" });
    expect(getUsageSummary(db)).toMatchObject({ totalRequests: 1, totalInputTokens: 20, totalOutputTokens: 10 });
    await provider.forceFlush();
    const roots = exporter.getFinishedSpans().filter((span) => span.name === "assistant.request");
    expect(roots).toHaveLength(1);
    expect(roots[0].attributes["langfuse.observation.metadata.channel"]).toBe('"web"');
    expect(roots[0].attributes["langfuse.observation.metadata.role"]).toBe('"cleaner"');
  } finally { await app.close(); db.close(); }
});

it.each(["legacy", "langgraph"])("preserves Slack citations and reuses the checkpointed %s reply after a send failure", async (implementation) => {
  vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
  const db = createEvalFixture();
  try {
    scriptWallet();
    const jobs = new SlackJobs(db);
    await jobs.enqueue("fixture-wallet-event", { channel: "CFIXTURE", threadTs: "fixture-thread", slackUserId: "UEVAL2", text: "Guest wallet procedure?" });
    const postThreadReply = vi.fn(async (_channel: string, _thread: string, _text: string) => {});
    postThreadReply.mockRejectedValueOnce(new Error("Scripted Slack send failure"));

    expect(await runSlackWorker(db, { postThreadReply, telemetry })).toBe(0);
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(db.prepare("SELECT status,response IS NOT NULL AS checkpointed FROM slack_jobs").get())
      .toEqual({ status: "pending", checkpointed: 1 });
    db.prepare("UPDATE slack_jobs SET available_at=0 WHERE event_id=?").run("fixture-wallet-event");

    await provider.forceFlush();
    const assistantSpans = () => exporter.getFinishedSpans().filter((span) => span.attributes["langfuse.observation.metadata.attempt"] === undefined);
    const recordedBeforeRetry = assistantSpans().map((span) => span.spanContext().spanId);
    expect(await runSlackWorker(db, { postThreadReply, telemetry })).toBe(1);
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(getUsageSummary(db).totalRequests).toBe(1);
    expect(postThreadReply).toHaveBeenCalledTimes(2);
    expect(postThreadReply.mock.calls[0]).toEqual(["CFIXTURE", "fixture-thread", "Fictional example (draft SOP): Notify the Admin. From: Lost and Found SOP [chunk 7]"]);
    expect(postThreadReply.mock.calls[1]).toEqual(postThreadReply.mock.calls[0]);
    expect(db.prepare("SELECT status,payload,response FROM slack_jobs").get()).toEqual({ status: "completed", payload: null, response: null });
    await provider.forceFlush();
    const recorded = exporter.getFinishedSpans();
    expect(assistantSpans().map((span) => span.spanContext().spanId)).toEqual(recordedBeforeRetry);
    expect(recorded.filter((span) => span.name === "call_model")).toHaveLength(2);
    const roots = recorded.filter((span) => span.name === "assistant.request");
    expect(roots).toHaveLength(1);
    expect(roots[0].attributes["langfuse.observation.metadata.channel"]).toBe('"slack"');
    const jobSpans = recorded.filter((span) => span.name === "slack.job");
    const deliveries = recorded.filter((span) => span.name.startsWith("Slack reply: "));
    expect(jobSpans).toHaveLength(2);
    expect(deliveries).toHaveLength(2);
    expect(roots[0].parentSpanContext?.spanId).toBe(jobSpans[0].spanContext().spanId);
    expect(jobSpans.map((span) => span.attributes["langfuse.observation.metadata.attempt"])).toEqual(["1", "2"]);
    expect(jobSpans.map((span) => span.attributes["langfuse.observation.metadata.reusedReply"])).toEqual(["false", "true"]);
    expect(deliveries.map((span) => span.attributes["langfuse.observation.metadata.status"])).toEqual(['"error"', '"completed"']);
    for (const [index, delivery] of deliveries.entries()) {
      expect(delivery.parentSpanContext?.spanId).toBe(jobSpans[index].spanContext().spanId);
    }
  } finally { db.close(); }
});

it.each(["legacy", "langgraph"])("does not requeue a committed %s claim when worker flush fails", async (implementation) => {
  vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
  const db = createEvalFixture();
  const text = (value: string) => ({ content: [{ type: "text", text: value }], usage: { input_tokens: 10, output_tokens: 5 } });
  const tool = (name: string, input = {}) => ({ content: [{ type: "tool_use", id: "fixture-claim", name, input }], usage: { input_tokens: 10, output_tokens: 5 } });
  try {
    createMock.mockResolvedValueOnce(tool("propose_claim_property", { property_id: 4 })).mockResolvedValueOnce(text("Confirm Unit 4?"));
    await runAssistant("Claim Unit 4.", { ...context(db, "alice"), telemetry });
    await new SlackJobs(db).enqueue("fixture-confirm-event", { channel: "CFIXTURE", threadTs: "fixture-thread", slackUserId: "UEVAL2", text: "Yes, confirm Unit 4." });
    createMock.mockResolvedValueOnce(tool("execute_pending_action")).mockResolvedValueOnce(text("Claimed Unit 4."));
    const flush = vi.spyOn(provider, "forceFlush").mockRejectedValue(new Error("SYNTHETIC_PRIVATE_FLUSH_FAILURE"));
    const postThreadReply = vi.fn(async () => {});
    const logFailure = vi.fn();
    expect(await runSlackWorker(db, { postThreadReply, telemetry }, logFailure)).toBe(1);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(logFailure).not.toHaveBeenCalled();
    expect(db.prepare("SELECT status,payload,response FROM slack_jobs").get()).toEqual({ status: "completed", payload: null, response: null });
    expect(db.prepare("SELECT cleaner_id FROM picks WHERE property_id=4").get()).toEqual({ cleaner_id: 2 });
    expect(getUsageSummary(db)).toMatchObject({ totalRequests: 2, totalInputTokens: 40, totalOutputTokens: 20 });
    expect(await runSlackWorker(db, { postThreadReply, telemetry }, logFailure)).toBe(0);
    expect(createMock).toHaveBeenCalledTimes(4);
    expect(postThreadReply).toHaveBeenCalledTimes(1);
  } finally { db.close(); }
});
