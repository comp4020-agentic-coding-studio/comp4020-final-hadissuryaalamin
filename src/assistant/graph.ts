import type Anthropic from "@anthropic-ai/sdk";
import type { MessageParam, ToolResultBlockParam, ToolUseBlock } from "@anthropic-ai/sdk/resources/messages";
import { StateSchema, type GraphNode } from "@langchain/langgraph";
import * as z from "zod";
import { runTool, type RunToolContext, type ToolSchema } from "./tools.ts";
import type { ManualSearchResult } from "../rag/search.ts";
import { finishManualAnswer, type ManualAnswerSource } from "../rag/answers.ts";

// SDK values are internal; z.custom supplies types, not a replacement input validator.
export const AssistantState = new StateSchema({
  messages: z.array(z.custom<MessageParam>()),
  modelCalls: z.number().default(0),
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
): GraphNode<typeof AssistantState> {
  return async (state) => {
    const response = await client.messages.create({
      ...request,
      max_tokens: 1024,
      messages: state.messages,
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
    };
  };
}

/** Validate current-request evidence and preserve the existing web/plain-text source contract. */
export function createFinalizeNode(
  onSources?: (sources: ManualAnswerSource[]) => void,
): GraphNode<typeof AssistantState> {
  return (state) => ({ reply: finishManualAnswer(state.lastText, state.manualSearches, onSources) });
}
