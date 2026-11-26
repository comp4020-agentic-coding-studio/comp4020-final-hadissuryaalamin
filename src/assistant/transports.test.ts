import fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEvalFixture } from "../../evals/fixtures.ts";
import assistantRoutes from "../api/assistant.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../auth/session.ts";
import { SlackJobs } from "../slack/jobs.ts";
import { runSlackWorker } from "../slack/worker.ts";
import { getUsageSummary } from "./usage.ts";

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
});
afterEach(() => vi.unstubAllEnvs());

it.each(["legacy", "langgraph"])("preserves authenticated web reply/source metadata through the real %s entry point", async (implementation) => {
  vi.stubEnv("ASSISTANT_ORCHESTRATION", implementation);
  const db = createEvalFixture();
  const app = fastify();
  app.register(assistantRoutes, { db });
  try {
    const payload = { message: "What should I do if I find a guest wallet?", role: "admin", userId: 1 };
    expect((await app.inject({ method: "POST", url: "/api/assistant", payload })).statusCode).toBe(401);
    expect(createMock).not.toHaveBeenCalled();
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

    expect(await runSlackWorker(db, { postThreadReply })).toBe(0);
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(db.prepare("SELECT status,response IS NOT NULL AS checkpointed FROM slack_jobs").get())
      .toEqual({ status: "pending", checkpointed: 1 });
    db.prepare("UPDATE slack_jobs SET available_at=0 WHERE event_id=?").run("fixture-wallet-event");

    expect(await runSlackWorker(db, { postThreadReply })).toBe(1);
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(getUsageSummary(db).totalRequests).toBe(1);
    expect(postThreadReply).toHaveBeenCalledTimes(2);
    expect(postThreadReply.mock.calls[0]).toEqual(["CFIXTURE", "fixture-thread", "Fictional example (draft SOP): Notify the Admin. From: Lost and Found SOP [chunk 7]"]);
    expect(postThreadReply.mock.calls[1]).toEqual(postThreadReply.mock.calls[0]);
    expect(db.prepare("SELECT status,payload,response FROM slack_jobs").get()).toEqual({ status: "completed", payload: null, response: null });
  } finally { db.close(); }
});
