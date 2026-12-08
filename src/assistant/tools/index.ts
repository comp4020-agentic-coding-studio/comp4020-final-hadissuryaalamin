import { searchManuals } from "../../rag/search.ts";
import { disabledTelemetry, type TraceOutcome } from "../telemetry.ts";
import { cancelPendingAction, executePendingAction } from "./confirmations.ts";
import type { RunToolContext } from "./context.ts";
import { proposeClaimProperty, proposeCreateCleaner, proposeCreateCleanersFromFile, proposeCreateProperties, proposeCreatePropertiesFromFile, proposeReleaseProperty, proposeReviewBatchFromFile } from "./proposals.ts";
import { runReadTool } from "./reads.ts";
import { getLowStock, getOpenOrders } from "./stock-reads.ts";
import { TOOLS_FOR_ROLE } from "./schemas.ts";

export type { RunToolContext } from "./context.ts";
export * from "./schemas.ts";

/**
 * Dispatches a tool call by name, scoped strictly to `ctx.role`'s own tool
 * set (never the union of all tools). An admin ctx must never be able to
 * call `get_my_status`, nor a cleaner ctx `get_reviews_summary`, even if a
 * crafted request asks for it directly. `input` is the model's tool-call
 * arguments (unused by the read-only tools, required by the propose_* ones).
 */
export async function runTool(
  name: string,
  ctx: RunToolContext,
  input?: Record<string, unknown>,
): Promise<unknown> {
  return (ctx.telemetry ?? disabledTelemetry).observe("tool", { toolName: name }, async (scope) => {
    scope.recordDemoIO({ input: { tool: name, arguments: input ?? {} } });
    let outcome: TraceOutcome | undefined;
    const result = await dispatchTool(name, { ...ctx, telemetry: scope }, input, (value) => { outcome = value; });
    const refused = (result as { status?: unknown } | null)?.status === "forbidden";
    scope.update({ status: name === "search_manuals" ? (result as { status: string }).status : refused ? "forbidden" : "completed", ...(outcome ? { outcome } : {}) });
    scope.recordDemoIO({ output: result });
    return result;
  });
}

async function dispatchTool(name: string, ctx: RunToolContext, input: Record<string, unknown> | undefined,
  outcome: (value: TraceOutcome) => void): Promise<unknown> {
  const allowed = TOOLS_FOR_ROLE[ctx.role];
  if (!allowed.some((tool) => tool.name === name)) {
    throw new Error(`Tool "${name}" is not available for role "${ctx.role}"`);
  }

  switch (name) {
    case "get_my_status":
    case "get_leaderboard":
      return runReadTool(name, ctx);
    case "search_manuals":
      if (Object.keys(input ?? {}).some((key) => key !== "query") ||
          typeof input?.query !== "string" || !input.query.trim() || input.query.trim().length > 500) {
        return { status: "invalid_input", message: "Search shared cleaner SOPs with a query of 1-500 characters only.", chunks: [] };
      }
      return searchManuals(ctx, { query: input.query });
    case "get_properties":
    case "get_reviews_summary":
      return runReadTool(name, ctx);
    case "get_low_stock":
      return getLowStock(ctx);
    case "get_open_orders":
      return getOpenOrders(ctx);
    case "propose_claim_property":
      return proposeClaimProperty(ctx, input, outcome);
    case "propose_release_property":
      return proposeReleaseProperty(ctx, input);
    case "propose_review_batch_from_file":
      return proposeReviewBatchFromFile(ctx);
    case "propose_create_cleaners_from_file":
      return proposeCreateCleanersFromFile(ctx);
    case "propose_create_properties_from_file":
      return proposeCreatePropertiesFromFile(ctx);
    case "propose_create_cleaner":
      return proposeCreateCleaner(ctx, input);
    case "propose_create_properties":
      return proposeCreateProperties(ctx, input);
    case "execute_pending_action":
      return executePendingAction(ctx, outcome);
    case "cancel_pending_action":
      return cancelPendingAction(ctx);
    default:
      // Unreachable: `allowed.some(...)` above already validated `name`
      // against this role's tool set.
      throw new Error(`Unknown tool "${name}"`);
  }
}
