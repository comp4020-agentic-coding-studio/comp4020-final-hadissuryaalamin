import type Anthropic from "@anthropic-ai/sdk";
import type { MessageParam, ToolResultBlockParam, ToolUseBlock } from "@anthropic-ai/sdk/resources/messages";
import { END, START, StateGraph, StateSchema, type GraphNode } from "@langchain/langgraph";
import * as z from "zod";
import { runTool, type RunToolContext, type ToolSchema } from "./tools.ts";
import type { ManualSearchResult } from "../rag/search.ts";
import { finishManualAnswer, type ManualAnswerSource } from "../rag/answers.ts";
import { MAX_ROUND_TRIPS, MAX_TOKENS, TOO_SLOW_TEXT } from "./limits.ts";
import { disabledTelemetry, telemetryModel, type AssistantTelemetry } from "./telemetry.ts";

// SDK values are internal; z.custom supplies types, not a replacement input validator.
export const AssistantState = new StateSchema({
  messages: z.array(z.custom<MessageParam>()),
  modelCalls: z.number().default(0),
  roundLimitReached: z.boolean().default(false),
  lastText: z.string().default(""),
  reply: z.string().default(""),
  toolCalls: z.array(z.custom<ToolUseBlock>()).default(() => []),
  manualSearches: z.array(z.custom<ManualSearchResult>()).default(() => []),
  totalInputTokens: z.number().default(0),
  totalOutputTokens: z.number().default(0),
});

/** The backend supplies its configured SDK client, prompt and role-scoped tools. */
export function createCallModelNode(
  client: Anthropic,
  request: { model: string; system: string; tools: ToolSchema[] },
  telemetry: AssistantTelemetry = disabledTelemetry,
): GraphNode<typeof AssistantState> {
  return async (state) => {
    const response = await telemetry.observe("call_model", { model: telemetryModel(request.model) }, async (scope) => {
      const payload = {
        ...request,
        max_tokens: MAX_TOKENS,
        messages: state.messages,
      };
      scope.recordDemoIO({ input: payload });
      const response = await client.messages.create(payload);
      scope.update({ status: "ok", inputTokens: response.usage?.input_tokens, outputTokens: response.usage?.output_tokens });
      scope.recordDemoIO({ output: response });
      return response;
    });
    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();
    const toolCalls = response.content.filter(
      (block): block is ToolUseBlock => block.type === "tool_use",
    );

    return {
      modelCalls: state.modelCalls + 1,
      totalInputTokens: state.totalInputTokens + (response.usage?.input_tokens ?? 0),
      totalOutputTokens: state.totalOutputTokens + (response.usage?.output_tokens ?? 0),
      lastText: text || state.lastText,
      toolCalls,
      // Stage 1 appends assistant content only when a tool-result turn must follow.
      ...(toolCalls.length ? { messages: [...state.messages, { role: "assistant" as const, content: response.content }] } : {}),
    };
  };
}

/** Bind the authenticated context and proposal snapshot before any model/tool node runs. */
export function createRunToolsNode(
  ctx: RunToolContext & { pendingProposalId: string | null },
): GraphNode<typeof AssistantState> {
  const toolContext = { ...ctx, pendingProposalId: ctx.pendingProposalId ?? null };
  return async (state) => {
    if (!state.toolCalls.length) return {};
    const manualSearches: ManualSearchResult[] = [];
    const results = await Promise.all(state.toolCalls.map(async (block): Promise<ToolResultBlockParam> => {
      try {
        const result = await runTool(block.name, toolContext, block.input as Record<string, unknown> | undefined);
        let evidence = result;
        if (block.name === "search_manuals") {
          const search = result as ManualSearchResult;
          manualSearches.push(search);
          // Match Stage 1: expose exact citation IDs while retaining raw chunks for final validation.
          evidence = { ...search, chunks: search.chunks.map(({ chunk_index: _index, ...chunk }) => ({
            ...chunk, citation: `From: ${chunk.source} [chunk ${chunk.id}]`,
          })) };
        }
        return { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(evidence) };
      } catch (error) {
        return {
          type: "tool_result", tool_use_id: block.id, is_error: true,
          content: error instanceof Error ? error.message : String(error),
        };
      }
    }));

    return {
      messages: [...state.messages, { role: "user" as const, content: results }],
      manualSearches: [...state.manualSearches, ...manualSearches],
      toolCalls: [],
      roundLimitReached: state.modelCalls >= MAX_ROUND_TRIPS,
    };
  };
}

/** Validate current-request evidence and preserve the existing web/plain-text source contract. */
export function createFinalizeNode(
  onSources?: (sources: ManualAnswerSource[]) => void,
  telemetry: AssistantTelemetry = disabledTelemetry,
): GraphNode<typeof AssistantState> {
  return async (state) => ({
    reply: await telemetry.observe("finalize", {}, (scope) => {
      const text = state.lastText || (state.roundLimitReached ? TOO_SLOW_TEXT : "");
      scope.recordDemoIO({ input: { generatedText: text, searches: state.manualSearches } });
      const reply = finishManualAnswer(text, state.manualSearches, onSources, scope);
      scope.recordDemoIO({ output: { reply } });
      return reply;
    }),
  });
}

/** Build one request's bounded tool loop without persistent memory or graph retries. */
export function createAssistantGraph(
  client: Anthropic,
  request: Parameters<typeof createCallModelNode>[1],
  ctx: Parameters<typeof createRunToolsNode>[0],
  onSources?: (sources: ManualAnswerSource[]) => void,
) {
  return new StateGraph(AssistantState)
    .addNode("call_model", createCallModelNode(client, request, ctx.telemetry))
    .addNode("run_tools", createRunToolsNode(ctx))
    .addNode("finalize", createFinalizeNode(onSources, ctx.telemetry))
    .addEdge(START, "call_model")
    .addConditionalEdges("call_model", (state) => state.toolCalls.length ? "run_tools" : "finalize", ["run_tools", "finalize"])
    .addConditionalEdges("run_tools", (state) => state.modelCalls < MAX_ROUND_TRIPS ? "call_model" : "finalize", ["call_model", "finalize"])
    .addEdge("finalize", END)
    .compile();
}
