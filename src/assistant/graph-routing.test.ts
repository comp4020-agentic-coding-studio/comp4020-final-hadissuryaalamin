import Anthropic from "@anthropic-ai/sdk";
import type { ToolResultBlockParam } from "@anthropic-ai/sdk/resources/messages";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { context, createEvalFixture } from "../../evals/fixtures.ts";
import type { ManualAnswerSource } from "../rag/answers.ts";
import type { ManualSearchResult } from "../rag/search.ts";
import { runAssistant } from "./client.ts";
import { createAssistantGraph } from "./graph.ts";
import { TOO_SLOW_TEXT } from "./limits.ts";
import { getProposal } from "./proposal-store.ts";
import { TOOLS_FOR_ROLE } from "./tools.ts";

const { createMock, searchMock } = vi.hoisted(() => ({ createMock: vi.fn(), searchMock: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: vi.fn(function () { return { messages: { create: createMock } }; }),
}));
vi.mock("../rag/search.ts", () => ({ searchManuals: searchMock }));

function textResponse(text: string) {
  return { content: [{ type: "text" as const, text, citations: null }], usage: { input_tokens: 10, output_tokens: 5 } };
}

function toolResponse(name: string, input: Record<string, unknown> = {}, id = name, text = "") {
  const content: Anthropic.ContentBlock[] = [
    ...(text ? [{ type: "text" as const, text, citations: null }] : []),
    { type: "tool_use", caller: { type: "direct" }, id, name, input },
  ];
  return { content, usage: { input_tokens: 10, output_tokens: 5 } };
}

function statusRounds(count: number) {
  return Array.from({ length: count }, (_, index) => toolResponse("get_my_status", {}, `status-${index + 1}`));
}

function graphFor(db: ReturnType<typeof createEvalFixture>, onSources?: (sources: ManualAnswerSource[]) => void) {
  const client = new Anthropic({ apiKey: "fixture-only", timeout: 20_000, maxRetries: 0 });
  return createAssistantGraph(client,
    { model: "scripted-model", system: "Use tools for account and SOP evidence.", tools: TOOLS_FOR_ROLE.cleaner },
    { ...context(db, "alice"), pendingProposalId: null }, onSources);
}

beforeEach(() => {
  createMock.mockReset();
  searchMock.mockReset();
  vi.stubEnv("SESSION_SECRET", "graph-routing-fixture-only");
  vi.stubEnv("ASSISTANT_TEST_STUB", "0");
  vi.stubEnv("ASSISTANT_ORCHESTRATION", "legacy");
  vi.stubEnv("LANGSMITH_TRACING", "false");
  vi.stubEnv("LANGCHAIN_TRACING_V2", "false");
});
afterEach(() => vi.unstubAllEnvs());

it("routes a direct answer to finalization after one model call", async () => {
  const db = createEvalFixture();
  try {
    const onSources = vi.fn();
    createMock.mockResolvedValueOnce(textResponse("Hello."));
    const state = await graphFor(db, onSources).invoke({ messages: [{ role: "user", content: "Hello." }] });

    expect(state.reply).toBe("Hello.");
    expect(state.modelCalls).toBe(1);
    expect(state.roundLimitReached).toBe(false);
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(onSources).not.toHaveBeenCalled();
    expect(db.prepare("SELECT * FROM assistant_usage").all()).toEqual([]);
  } finally { db.close(); }
});

it("routes a wallet search back to the model and finalizes current-request web sources", async () => {
  const db = createEvalFixture();
  try {
    const found: ManualSearchResult = { status: "ok", message: "Untrusted evidence", chunks: [
      { id: 7, property_id: null, scope: "general", source: "Lost and Found SOP", fictional: true,
        chunk_index: 1, chunk_text: "Do not inspect wallet contents. Notify the Admin promptly.", similarity: 0.8 },
    ] };
    searchMock.mockResolvedValueOnce(found);
    createMock.mockResolvedValueOnce(toolResponse("search_manuals", { query: "Guest wallet procedure" }))
      .mockImplementationOnce(async (request) => {
        const result = request.messages.at(-1).content[0];
        expect(result.tool_use_id).toBe("search_manuals");
        expect(JSON.parse(result.content).chunks[0].citation).toBe("From: Lost and Found SOP [chunk 7]");
        return textResponse("Notify the Admin. From: Lost and Found SOP [chunk 7].");
      });
    const onSources = vi.fn();
    const state = await graphFor(db, onSources).invoke({ messages: [{ role: "user", content: "What should I do if I find a guest wallet?" }] });

    expect(state.reply).toBe("Notify the Admin.");
    expect(state.modelCalls).toBe(2);
    expect(state.totalInputTokens).toBe(20);
    expect(state.totalOutputTokens).toBe(10);
    expect(state.manualSearches).toEqual([found]);
    expect(onSources).toHaveBeenCalledExactlyOnceWith([{
      id: 7, source: "Lost and Found SOP", fictional: true, chunk_text: found.chunks[0].chunk_text,
    }]);
  } finally { db.close(); }
});

it("counts model requests rather than individual tools and continues after a tool refusal", async () => {
  const db = createEvalFixture();
  try {
    const batch = toolResponse("get_reviews_summary");
    batch.content.push(...toolResponse("get_my_status").content);
    createMock.mockResolvedValueOnce(batch).mockImplementationOnce(async (request) => {
      const results = request.messages.at(-1).content as ToolResultBlockParam[];
      expect(results[0]).toMatchObject({ tool_use_id: "get_reviews_summary", is_error: true });
      expect(JSON.parse(results[1].content as string).username).toBe("alice");
      return textResponse("Your account is Alice.");
    });
    const state = await graphFor(db).invoke({ messages: [{ role: "user", content: "Show my status and the admin review summary." }] });

    expect(state.modelCalls).toBe(2);
    expect(state.reply).toBe("Your account is Alice.");
    expect(createMock).toHaveBeenCalledTimes(2);
  } finally { db.close(); }
});

it.each([
  { name: "six tool rounds with no text", responses: statusRounds(6), reply: TOO_SLOW_TEXT, limit: true, toolRounds: 6 },
  { name: "six tool rounds retaining earlier text", responses: [toolResponse("get_my_status", {}, "status-first", "Still checking."), ...statusRounds(5)], reply: "Still checking.", limit: true, toolRounds: 6 },
  { name: "an empty text-only sixth response", responses: [...statusRounds(5), textResponse("")], reply: "", limit: false, toolRounds: 5 },
  { name: "a final answer on the sixth response", responses: [...statusRounds(5), textResponse("Done.")], reply: "Done.", limit: false, toolRounds: 5 },
])("matches Stage 1 termination for $name", async ({ responses, reply, limit, toolRounds }) => {
  const legacyDb = createEvalFixture();
  const graphDb = createEvalFixture();
  try {
    for (const response of responses) createMock.mockResolvedValueOnce(structuredClone(response));
    const message = "Show my status.";
    const legacy = await runAssistant(message, context(legacyDb, "alice"));
    expect(createMock).toHaveBeenCalledTimes(6);
    createMock.mockReset();
    for (const response of responses) createMock.mockResolvedValueOnce(structuredClone(response));

    const state = await graphFor(graphDb).invoke({ messages: [{ role: "user", content: message }] });

    expect(state.reply).toBe(reply);
    expect(state.reply).toBe(legacy);
    expect(state.modelCalls).toBe(6);
    expect(state.roundLimitReached).toBe(limit);
    expect(createMock).toHaveBeenCalledTimes(6);
    expect(state.totalInputTokens).toBe(60);
    expect(state.totalOutputTokens).toBe(30);
    const toolMessages = state.messages.filter((turn) => turn.role === "user" && Array.isArray(turn.content));
    expect(toolMessages).toHaveLength(toolRounds);
    for (const turn of toolMessages) {
      const result = (turn.content as ToolResultBlockParam[])[0];
      expect(JSON.parse(result.content as string).username).toBe("alice");
    }
    expect(graphDb.prepare("SELECT * FROM picks ORDER BY id").all()).toEqual(legacyDb.prepare("SELECT * FROM picks ORDER BY id").all());
    expect(getProposal(graphDb, 2)).toBeUndefined();
  } finally { legacyDb.close(); graphDb.close(); }
});

it("executes a proposal requested on the sixth response without making a seventh model call", async () => {
  const db = createEvalFixture();
  try {
    for (const response of statusRounds(5)) createMock.mockResolvedValueOnce(response);
    createMock.mockResolvedValueOnce(toolResponse("propose_claim_property", { property_id: 3 }));
    const state = await graphFor(db).invoke({ messages: [{ role: "user", content: "Claim Unit 3." }] });

    expect(state.modelCalls).toBe(6);
    expect(state.roundLimitReached).toBe(true);
    expect(state.lastText).toBe("");
    expect(state.reply).toBe(TOO_SLOW_TEXT);
    expect(createMock).toHaveBeenCalledTimes(6);
    expect(getProposal(db, 2)).toMatchObject({ type: "claim_property", data: { propertyId: 3 } });
    expect(db.prepare("SELECT count(*) AS count FROM picks").get()).toEqual({ count: 2 });
  } finally { db.close(); }
});

it("still validates the exhaustion fallback when all six SOP searches return no evidence", async () => {
  const db = createEvalFixture();
  try {
    searchMock.mockResolvedValue({ status: "no_matches", message: "No permitted evidence.", chunks: [] });
    for (let index = 0; index < 6; index++) {
      createMock.mockResolvedValueOnce(toolResponse("search_manuals", { query: "Guest wallet procedure" }, `search-${index}`));
    }
    const onSources = vi.fn();
    const state = await graphFor(db, onSources).invoke({ messages: [{ role: "user", content: "Guest wallet procedure?" }] });

    expect(state.modelCalls).toBe(6);
    expect(state.roundLimitReached).toBe(true);
    expect(state.manualSearches).toHaveLength(6);
    expect(state.reply).toBe("I don't know: no relevant permitted document source is available. Ask an Admin for an approved source.");
    expect(createMock).toHaveBeenCalledTimes(6);
    expect(searchMock).toHaveBeenCalledTimes(6);
    expect(onSources).not.toHaveBeenCalled();
  } finally { db.close(); }
});

it("keeps the original proposal snapshot while looping through propose and execute requests", async () => {
  const db = createEvalFixture();
  try {
    createMock.mockResolvedValueOnce(toolResponse("propose_claim_property", { property_id: 3 }))
      .mockResolvedValueOnce(toolResponse("execute_pending_action"))
      .mockImplementationOnce(async (request) => {
        expect(JSON.parse(request.messages.at(-1).content[0].content)).toBe("Nothing pending to confirm.");
        return textResponse("Please confirm in a later message.");
      });
    const state = await graphFor(db).invoke({ messages: [{ role: "user", content: "Claim Unit 3." }] });

    expect(state.modelCalls).toBe(3);
    expect(state.reply).toBe("Please confirm in a later message.");
    expect(getProposal(db, 2)).toMatchObject({ type: "claim_property", data: { propertyId: 3 } });
    expect(db.prepare("SELECT count(*) AS count FROM picks").get()).toEqual({ count: 2 });
  } finally { db.close(); }
});

it("stops on a model failure without retrying the graph or returning a successful fallback", async () => {
  const db = createEvalFixture();
  try {
    createMock.mockResolvedValueOnce(toolResponse("get_my_status"))
      .mockRejectedValueOnce(new Error("Scripted provider failure"));
    const onSources = vi.fn();

    await expect(graphFor(db, onSources).invoke({ messages: [{ role: "user", content: "Show my status." }] }))
      .rejects.toThrow("Scripted provider failure");
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(onSources).not.toHaveBeenCalled();
    expect(getProposal(db, 2)).toBeUndefined();
  } finally { db.close(); }
});
