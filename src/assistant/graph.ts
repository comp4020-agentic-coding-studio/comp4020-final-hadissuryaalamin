import type Anthropic from "@anthropic-ai/sdk";
import type { MessageParam, ToolUseBlock } from "@anthropic-ai/sdk/resources/messages";
import { StateSchema, type GraphNode } from "@langchain/langgraph";
import * as z from "zod";
import type { ToolSchema } from "./tools.ts";

// SDK values are internal; z.custom supplies types, not a replacement input validator.
export const AssistantState = new StateSchema({
  messages: z.array(z.custom<MessageParam>()),
  modelCalls: z.number().default(0),
  lastText: z.string().default(""),
  toolCalls: z.array(z.custom<ToolUseBlock>()).default(() => []),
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
