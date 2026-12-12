import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { context, createEvalFixture } from "../../evals/fixtures.ts";
import { runAssistant } from "./client.ts";
import * as graph from "./graph.ts";
import { getProposal, setProposal } from "./proposal-store.ts";
import { getUsageSummary } from "./usage.ts";

const { createMock, searchMock, constructorMock } = vi.hoisted(() => ({ createMock: vi.fn(), searchMock: vi.fn(), constructorMock: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({ default: vi.fn(function (options) {
  constructorMock(options);
  return { messages: { create: createMock } };
}) }));
vi.mock("../rag/search.ts", () => ({ searchManuals: searchMock }));

function textResponse(text = "Done.") {
  return { content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 5 } };
}
function toolResponse(name: string) {
  return { content: [{ type: "tool_use", id: "fixture-tool", name, input: {} }], usage: { input_tokens: 10, output_tokens: 5 } };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SESSION_SECRET", "orchestration-fixture-only");
  vi.stubEnv("ASSISTANT_TEST_STUB", "0");
  vi.stubEnv("ASSISTANT_ORCHESTRATION", "langgraph");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("ANTHROPIC_BASE_URL", undefined);
  vi.stubEnv("ANTHROPIC_MODEL", undefined);
  vi.stubEnv("LANGSMITH_TRACING", "false");
  vi.stubEnv("LANGCHAIN_TRACING_V2", "false");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("defaults to the legacy loop when no orchestration flag is configured", async () => {
  vi.stubEnv("ASSISTANT_ORCHESTRATION", undefined);
  const build = vi.spyOn(graph, "createAssistantGraph");
  const db = createEvalFixture();
  try {
    createMock.mockResolvedValueOnce(textResponse());
    expect(await runAssistant("Hello.", context(db, "alice"))).toBe("Done.");
    expect(build).not.toHaveBeenCalled();
    expect(getUsageSummary(db).totalRequests).toBe(1);
  } finally { db.close(); }
});

it("selects the graph once and retains the existing SDK configuration and usage contract", async () => {
  const build = vi.spyOn(graph, "createAssistantGraph");
  const db = createEvalFixture();
  try {
    createMock.mockResolvedValueOnce(toolResponse("get_my_status")).mockResolvedValueOnce(textResponse());
    expect(await runAssistant("Show my status.", context(db, "alice"))).toBe("Done.");
    expect(build).toHaveBeenCalledTimes(1);
    expect(constructorMock).toHaveBeenCalledExactlyOnceWith({ baseURL: undefined, apiKey: undefined, timeout: 20_000, maxRetries: 0 });
    expect(getUsageSummary(db)).toMatchObject({ totalRequests: 1, totalInputTokens: 20, totalOutputTokens: 10 });
  } finally { db.close(); }
});

it("rejects an invalid selector before making model calls or recording usage", async () => {
  vi.stubEnv("ASSISTANT_ORCHESTRATION", "invalid-fixture-value");
  const db = createEvalFixture();
  try {
    await expect(runAssistant("Hello.", context(db, "alice"))).rejects.toThrow("Invalid assistant orchestration configuration.");
    expect(constructorMock).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
    expect(getUsageSummary(db).totalRequests).toBe(0);
  } finally { db.close(); }
});

it("keeps the HTTP-contract stub before flag validation and SDK construction", async () => {
  vi.stubEnv("ASSISTANT_TEST_STUB", "1");
  vi.stubEnv("ASSISTANT_ORCHESTRATION", "invalid-fixture-value");
  const db = createEvalFixture();
  try {
    expect(await runAssistant("Hello.", context(db, "alice"))).toBe("stubbed reply for tests");
    expect(constructorMock).not.toHaveBeenCalled();
    expect(getUsageSummary(db).totalRequests).toBe(0);
  } finally { db.close(); }
});

it("records usage once and masks errors when the first graph model call fails", async () => {
  const db = createEvalFixture();
  try {
    createMock.mockRejectedValueOnce(new Error("private provider failure"));
    await expect(runAssistant("Show my status.", context(db, "alice"))).rejects.toThrow("Could not reach the assistant right now.");
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(getUsageSummary(db)).toMatchObject({ totalRequests: 1, totalInputTokens: 0, totalOutputTokens: 0 });
  } finally { db.close(); }
});

it("retains accumulated usage when the source callback fails during finalization", async () => {
  const db = createEvalFixture();
  try {
    searchMock.mockResolvedValueOnce({ status: "ok", message: "Untrusted evidence", chunks: [
      { id: 7, property_id: null, scope: "general", source: "Lost and Found SOP", fictional: true,
        chunk_index: 0, chunk_text: "Notify the Admin.", similarity: 0.8 },
    ] });
    createMock.mockResolvedValueOnce({ content: [{ type: "tool_use", id: "search", name: "search_manuals", input: { query: "Wallet procedure" } }], usage: { input_tokens: 10, output_tokens: 5 } })
      .mockResolvedValueOnce(textResponse("Notify the Admin. From: Lost and Found SOP [chunk 7]."));
    const onSources = vi.fn(() => { throw new Error("private callback failure"); });
    await expect(runAssistant("Guest wallet procedure?", context(db, "alice"), undefined, onSources)).rejects.toThrow("Could not reach the assistant right now.");
    expect(onSources).toHaveBeenCalledTimes(1);
    expect(getUsageSummary(db)).toMatchObject({ totalRequests: 1, totalInputTokens: 20, totalOutputTokens: 10 });
  } finally { db.close(); }
});

it("does not replay a failed graph through the legacy loop after a confirmed write committed", async () => {
  const build = vi.spyOn(graph, "createAssistantGraph");
  const db = createEvalFixture();
  try {
    setProposal(db, 2, "claim_property", { propertyId: 3 }, "Claim Unit 3.");
    createMock.mockResolvedValueOnce(toolResponse("execute_pending_action"))
      .mockRejectedValueOnce(new Error("private provider failure after commit"));

    await expect(runAssistant("Yes, confirm that claim.", context(db, "alice"))).rejects.toThrow("Could not reach the assistant right now.");

    expect(build).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(getProposal(db, 2)).toBeUndefined();
    expect(db.prepare("SELECT cleaner_id FROM picks WHERE property_id=3").get()).toEqual({ cleaner_id: 2 });
    expect(getUsageSummary(db)).toMatchObject({ totalRequests: 1, totalInputTokens: 10, totalOutputTokens: 5 });
  } finally { db.close(); }
});
