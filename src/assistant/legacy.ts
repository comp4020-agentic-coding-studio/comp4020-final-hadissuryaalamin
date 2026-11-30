import type Anthropic from "@anthropic-ai/sdk";
import type { MessageParam, ToolResultBlockParam } from "@anthropic-ai/sdk/resources/messages";
import type { ManualSearchResult } from "../rag/search.ts";
import { MAX_ROUND_TRIPS, MAX_TOKENS, TOO_SLOW_TEXT } from "./limits.ts";
import { telemetryModel, type AssistantTelemetry } from "./telemetry.ts";
import { runTool, type RunToolContext, type ToolSchema } from "./tools.ts";

export interface TurnProgress {
  lastText: string;
  totalInputTokens: number;
  totalOutputTokens: number;
  manualSearches: ManualSearchResult[];
}

function extractText(content: Anthropic.ContentBlock[]): string {
  return content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

export async function runLegacyLoop(
  client: Anthropic,
  request: { model: string; system: string; tools: ToolSchema[]; messages: MessageParam[] },
  ctx: RunToolContext,
  telemetry: AssistantTelemetry,
  state: TurnProgress,
  finish: (text: string) => Promise<string>,
): Promise<string> {
  const { model, system, tools, messages } = request;
  for (let round = 0; round < MAX_ROUND_TRIPS; round++) {
    const response = await telemetry.observe("call_model", { model: telemetryModel(model) }, async (scope) => {
      const request = {
        model,
        max_tokens: MAX_TOKENS,
        system,
        tools,
        messages,
      };
      scope.recordDemoIO({ input: request });
      const response = await client.messages.create(request);
      scope.update({ status: "ok", inputTokens: response.usage?.input_tokens, outputTokens: response.usage?.output_tokens });
      scope.recordDemoIO({ output: response });
      return response;
    });

    state.totalInputTokens += response.usage?.input_tokens ?? 0;
    state.totalOutputTokens += response.usage?.output_tokens ?? 0;

    const text = extractText(response.content);
    if (text) {
      state.lastText = text;
    }

    const toolUseBlocks = response.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
    );

    if (toolUseBlocks.length === 0) {
      return await finish(state.lastText);
    }

    messages.push({ role: "assistant", content: response.content });

    const toolResults: ToolResultBlockParam[] = await Promise.all(
      toolUseBlocks.map(async (block) => {
        try {
          // block.input carries the model's actual tool-call arguments
          // (e.g. property_id) -- must be forwarded, or every input-taking
          // tool (propose_claim_property, propose_release_property) always
          // sees `undefined` and fails with "I need a valid ...". Found via
          // task 008's real end-to-end check (spec/assistant.test.ts's
          // ASSISTANT_TEST_STUB path never exercises this, since it never
          // reaches a real tool call).
          const result = await runTool(block.name, ctx, block.input as Record<string, unknown> | undefined);
          let evidence = result;
          if (block.name === "search_manuals") {
            const search = result as ManualSearchResult;
            state.manualSearches.push(search);
            // The internal section ordinal is not a citation ID; expose one unambiguous identifier.
            evidence = { ...search, chunks: search.chunks.map(({ chunk_index: _index, ...chunk }) => ({
              ...chunk, citation: `From: ${chunk.source} [chunk ${chunk.id}]`,
            })) };
          }
          return {
            type: "tool_result",
            tool_use_id: block.id,
            content: JSON.stringify(evidence),
          };
        } catch (err) {
          return {
            type: "tool_result",
            tool_use_id: block.id,
            content: err instanceof Error ? err.message : String(err),
            is_error: true,
          };
        }
      }),
    );

    messages.push({ role: "user", content: toolResults });
  }

  return await finish(state.lastText || TOO_SLOW_TEXT);
}
