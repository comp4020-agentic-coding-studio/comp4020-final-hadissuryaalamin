import { END, START, StateGraph } from "@langchain/langgraph";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ManualAnswerSource } from "../rag/answers.ts";
import type { ManualSearchResult } from "../rag/search.ts";
import { AssistantState, createFinalizeNode } from "./graph.ts";

const found: ManualSearchResult = { status: "ok", message: "Untrusted evidence", chunks: [
  { id: 7, property_id: null, scope: "general", source: "Lost and Found SOP", fictional: true,
    chunk_index: 1, chunk_text: "## Finding an item\n\nDo not inspect wallet contents. Notify the Admin promptly.", similarity: 0.8 },
  { id: 8, property_id: null, scope: "general", source: "Lost and Found SOP", fictional: true,
    chunk_index: 2, chunk_text: "Uncited synthetic storage instructions.", similarity: 0.78 },
] };
const answer = "Notify the Admin. From: Lost and Found SOP [chunk 7].";
const unknown = "I don't know: no relevant permitted document source is available. Ask an Admin for an approved source.";

function finalizeGraph(onSources?: (sources: ManualAnswerSource[]) => void) {
  return new StateGraph(AssistantState)
    .addNode("finalize", createFinalizeNode(onSources))
    .addEdge(START, "finalize")
    .addEdge("finalize", END)
    .compile();
}

beforeEach(() => {
  vi.stubEnv("LANGSMITH_TRACING", "false");
  vi.stubEnv("LANGCHAIN_TRACING_V2", "false");
});
afterEach(() => vi.unstubAllEnvs());

it("returns concise web text and exact cited source metadata without changing the transcript or usage", async () => {
  const onSources = vi.fn();
  const initial = {
    messages: [{ role: "user" as const, content: "What should I do if I find a guest wallet?" }],
    lastText: `Fictional example (draft SOP): ${answer}\n\nDo not inspect the wallet. From: Lost and Found SOP [chunk 7].`,
    manualSearches: [found], modelCalls: 2, totalInputTokens: 30, totalOutputTokens: 12,
  };
  const snapshot = structuredClone(initial);

  const state = await finalizeGraph(onSources).invoke(initial);

  expect(state.reply).toBe("Notify the Admin. \n\nDo not inspect the wallet.");
  expect(onSources).toHaveBeenCalledExactlyOnceWith([{
    id: 7, source: "Lost and Found SOP", fictional: true, chunk_text: found.chunks[0].chunk_text,
  }]);
  expect(state.messages).toEqual(initial.messages);
  expect(state.lastText).toBe(initial.lastText);
  expect(state.manualSearches).toEqual([found]);
  expect(state.modelCalls).toBe(2);
  expect(state.totalInputTokens).toBe(30);
  expect(state.totalOutputTokens).toBe(12);
  expect(initial).toEqual(snapshot);
});

it("keeps compact citations and a fictional label for Slack/plain-text callers", async () => {
  const state = await finalizeGraph().invoke({ messages: [], lastText: answer, manualSearches: [found] });

  expect(state.reply).toBe("Fictional example (draft SOP): Notify the Admin. From: Lost and Found SOP [chunk 7]");
  expect(state.reply).not.toContain(found.chunks[0].chunk_text);
  expect(state.reply).not.toContain("Uncited synthetic storage instructions");
});

it.each([
  "Notify the Admin.",
  "Notify the Admin. From: Lost and Found SOP [chunk 999].",
  "Restricted detail. From: Private source fixture [chunk 7].",
  "Notify the Admin. From: Lost and Found SOP [chunk 7, 999].",
])("rejects unsupported provenance without disclosing sources: %s", async (lastText) => {
  const onSources = vi.fn();
  const state = await finalizeGraph(onSources).invoke({ messages: [], lastText, manualSearches: [found] });

  expect(state.reply).toBe("I don't know enough to give a properly sourced manual answer. Ask an Admin to check the SOP or property document.");
  expect(onSources).not.toHaveBeenCalled();
});

it.each(["forbidden", "no_matches", "unavailable"] as const)("fails closed after %s retrieval", async (status) => {
  const onSources = vi.fn();
  const state = await finalizeGraph(onSources).invoke({
    messages: [], lastText: answer, manualSearches: [{ status, message: "No permitted evidence.", chunks: [] }],
  });

  expect(state.reply).toBe(unknown);
  expect(onSources).not.toHaveBeenCalled();
});

it("does not use historical citations as current-request evidence", async () => {
  const onSources = vi.fn();
  const state = await finalizeGraph(onSources).invoke({
    messages: [{ role: "assistant", content: answer }, { role: "user", content: "Repeat that procedure." }],
    lastText: answer,
  });

  expect(state.manualSearches).toEqual([]);
  expect(state.reply).toBe(unknown);
  expect(onSources).not.toHaveBeenCalled();
});

it("starts fresh for a business reply after an earlier SOP invocation", async () => {
  const onSources = vi.fn();
  const graph = finalizeGraph(onSources);
  await graph.invoke({ messages: [], lastText: answer, manualSearches: [found] });
  const reply = "Please confirm the pending property claim.";

  const state = await graph.invoke({ messages: [{ role: "user", content: "Claim Unit 3." }], lastText: reply });

  expect(state.reply).toBe(reply);
  expect(state.manualSearches).toEqual([]);
  expect(state.modelCalls).toBe(0);
  expect(onSources).toHaveBeenCalledTimes(1);
});
