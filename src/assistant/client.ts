import { runLegacyLoop, type TurnProgress } from "./legacy.ts";
import { buildSystemPrompt, HISTORY_NOTE } from "./prompt.ts";
// Shared request setup, orchestration selection, and usage accounting.

import Anthropic from "@anthropic-ai/sdk";
import type { MessageParam } from "@anthropic-ai/sdk/resources/messages";
import { appendFileSync } from "node:fs";
import { finishManualAnswer, type ManualAnswerSource } from "../rag/answers.ts";
import { TOO_SLOW_TEXT } from "./limits.ts";
import { getProposal } from "./proposal-store.ts";
import { disabledTelemetry } from "./telemetry.ts";
import { TOOLS_FOR_ROLE, type RunToolContext } from "./tools.ts";
import { recordUsage } from "./usage.ts";

const DEFAULT_MODEL = "claude-sonnet-5";
const UNREACHABLE_TEXT = "Could not reach the assistant right now.";

/** One earlier turn of the on-screen conversation, as the chat page sends it. */
export interface HistoryTurn {
  role: "user" | "assistant";
  text: string;
}

/**
 * Runs one user message through the Anthropic tool-use loop, scoped to
 * `ctx.role`'s own tools (see `TOOLS_FOR_ROLE`/`runTool` in ./tools.ts).
 * Resolves to the assistant's final text reply; never throws a raw SDK
 * error (see the catch below) and never exceeds `MAX_ROUND_TRIPS` calls to
 * the API.
 */
export async function runAssistant(
  message: string,
  ctx: RunToolContext,
  history?: HistoryTurn[],
  onSources?: (sources: ManualAnswerSource[]) => void,
): Promise<string> {
  // Test-only stub (task 006/008): short-circuits before the Anthropic client
  // is ever constructed, so spec/'s HTTP contract tests can exercise the full
  // POST /api/assistant route — auth, validation, response shape — against a
  // real running server without making paid model calls or needing
  // ANTHROPIC_AUTH_TOKEN at all. Only the server process spec/ boots sets
  // this; never set it for a real deploy.
  if (process.env.ASSISTANT_TEST_STUB === "1") {
    return "stubbed reply for tests";
  }

  const orchestration = process.env.ASSISTANT_ORCHESTRATION ?? "legacy";
  if (orchestration !== "legacy" && orchestration !== "langgraph") {
    throw new Error("Invalid assistant orchestration configuration.");
  }

  return (ctx.telemetry ?? disabledTelemetry).observe("assistant.request", {
    channel: ctx.via === "slack" ? "slack" : "web", role: ctx.role, orchestration,
  }, async (scope) => {
    scope.recordDemoIO({ input: { message, history: history ?? [] } });
    const reply = await runAssistantTurn(message, { ...ctx, telemetry: scope }, history, onSources, orchestration);
    scope.recordDemoIO({ output: { reply } });
    return reply;
  });
}

async function runAssistantTurn(message: string, ctx: RunToolContext, history: HistoryTurn[] | undefined,
  onSources: ((sources: ManualAnswerSource[]) => void) | undefined, orchestration: "legacy" | "langgraph"): Promise<string> {
  const telemetry = ctx.telemetry ?? disabledTelemetry;

  const client = new Anthropic({
    baseURL: process.env.ANTHROPIC_BASE_URL,
    apiKey: process.env.ANTHROPIC_AUTH_TOKEN,
    timeout: 20_000, maxRetries: 0,
  });
  const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
  const tools = TOOLS_FOR_ROLE[ctx.role];

  // The server keeps no conversation: the chat page sends the turns still on
  // screen as `history`, plain text only. A pending action is still re-derived
  // from the server's own store every call, never from that history.
  const pending = await getProposal(ctx.db, ctx.userId);
  ctx = { ...ctx, pendingProposalId: pending?.id ?? null };
  let system = buildSystemPrompt(ctx.role, Boolean(onSources));
  if (history && history.length > 0) {
    system += HISTORY_NOTE;
  }
  if (pending) {
    system += [
      ` There is a pending proposed action awaiting confirmation: "${pending.description}".`,
      ` If the user's latest message is a clear, unambiguous yes, call execute_pending_action.`,
      ` If it is a clear no, call cancel_pending_action. If the message is unrelated to this`,
      ` proposal, ignore the pending action and answer the new message normally.`,
    ].join("");
  }

  const messages: MessageParam[] = [
    ...(history ?? []).map((turn): MessageParam => ({ role: turn.role, content: turn.text })),
    { role: "user", content: message },
  ];
  const progress: TurnProgress = { lastText: "", totalInputTokens: 0, totalOutputTokens: 0, manualSearches: [] };
  const traceReply = (text: string, reply: string) => {
    if (process.env.RAG_LOCAL_DEBUG === "1" && process.env.NODE_ENV === "development") {
      try {
        appendFileSync("data/local-rag/assistant-trace.jsonl", JSON.stringify({
          time: new Date().toISOString(), question: message, searches: progress.manualSearches,
          generatedText: text, reply, guardChangedAnswer: reply !== text,
        }) + "\n", { mode: 0o600 });
      } catch { console.error("Local RAG diagnostic trace could not be written"); }
    }
    return reply;
  };
  const finish = (text: string) => telemetry.observe("finalize", {}, (scope) => {
    scope.recordDemoIO({ input: { generatedText: text, searches: progress.manualSearches } });
    const reply = traceReply(text, finishManualAnswer(text, progress.manualSearches, onSources, scope));
    scope.recordDemoIO({ output: { reply } });
    return reply;
  });

  try {
    if (orchestration === "langgraph") {
      // Read completed state updates so a later failure still records prior model usage.
      const { createAssistantGraph } = await import("./graph.ts");
      const graph = createAssistantGraph(client, { model, system, tools },
        { ...ctx, pendingProposalId: ctx.pendingProposalId ?? null }, onSources);
      let reply = "";
      let roundLimitReached = false;
      for await (const state of await graph.stream({ messages }, { streamMode: "values" })) {
        progress.totalInputTokens = state.totalInputTokens;
        progress.totalOutputTokens = state.totalOutputTokens;
        progress.manualSearches = state.manualSearches;
        progress.lastText = state.lastText;
        reply = state.reply;
        roundLimitReached = state.roundLimitReached;
      }
      return traceReply(progress.lastText || (roundLimitReached ? TOO_SLOW_TEXT : ""), reply);
    }

    return await runLegacyLoop(client, { model, system, tools, messages }, ctx, telemetry, progress, finish);
  } catch (err) {
    throw new Error(UNREACHABLE_TEXT);
  } finally {
    await recordUsage(ctx.db, {
      userId: ctx.userId,
      inputTokens: progress.totalInputTokens,
      outputTokens: progress.totalOutputTokens,
    });
  }
}
