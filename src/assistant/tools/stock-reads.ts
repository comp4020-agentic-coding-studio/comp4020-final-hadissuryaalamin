import { listOrdersWithTotals } from "../../stock/deliveries.ts";
import type { StocktakeType } from "../../stock/catalogue.ts";
import { shortfallFor } from "../../stock/shortfall.ts";
import { hasToolAccess } from "../../tools/access.ts";
import type { RunToolContext } from "./context.ts";

const STOCK_TOOL = "stocktake-delivery";
const STOCKTAKE_TYPES: readonly StocktakeType[] = ["stock", "capital_linen"];

/** What a person without the grant is told. The same wording as the page's 403, so both read alike. */
export const STOCK_FORBIDDEN = {
  status: "forbidden",
  message: "You have not been given access to the Stocktake and delivery tool. Ask an admin to turn it on for you.",
} as const;

/** Admins pass without a grant, exactly as `requireTool` lets them through on the routes. */
async function mayUseStock(ctx: RunToolContext): Promise<boolean> {
  return ctx.role === "admin" || hasToolAccess(ctx.db, ctx.userId, STOCK_TOOL);
}

/**
 * Items below par in the latest finished count of each type. The "latest finished" rule is the
 * one `GET /api/stock/shortfall` uses, and both read the shortfall through `shortfallFor`, so
 * the assistant and the stock page can never disagree about the same count.
 */
export async function getLowStock(ctx: RunToolContext): Promise<unknown> {
  if (!await mayUseStock(ctx)) return STOCK_FORBIDDEN;
  const sessions = [];
  for (const type of STOCKTAKE_TYPES) {
    const session = await ctx.db.prepare(`SELECT id, finished_at FROM stocktake_sessions WHERE type = ? AND status = 'finished'
      ORDER BY finished_at DESC, id DESC LIMIT 1`).get(type) as { id: number; finished_at: string } | undefined;
    if (!session) continue;
    const short = await shortfallFor(ctx.db, session.id);
    sessions.push({
      type,
      session_id: session.id,
      finished_at: session.finished_at,
      items: short.map(({ item, counted, short: missing }) => ({
        name: item.name, category: item.category, supplier: item.supplier, par: item.par as number, par_unit: item.par_unit, counted, short: missing,
      })),
    });
  }
  return { sessions };
}

/**
 * Requests that have gone to Slack and orders that have been placed, newest first. A requested
 * order shows what was asked for (nothing is ordered yet, so nothing is outstanding); a placed
 * order shows only the lines still waiting on a delivery. Who requested it and the Slack
 * identifiers are left out: the model has no use for them.
 */
export async function getOpenOrders(ctx: RunToolContext): Promise<unknown> {
  if (!await mayUseStock(ctx)) return STOCK_FORBIDDEN;
  const open = [...await listOrdersWithTotals(ctx.db, "requested"), ...await listOrdersWithTotals(ctx.db, "placed")]
    .sort((a, b) => b.id - a.id);
  return {
    orders: open.map((order) => ({
      id: order.id,
      reference: order.reference,
      supplier: order.supplier,
      status: order.status,
      requested_at: order.requested_at,
      placed_at: order.placed_at,
      lines: order.lines
        .filter((line) => order.status === "requested" || line.outstanding > 0)
        .map(({ item_name, requested, ordered, received, outstanding }) => ({ item_name, requested, ordered, received, outstanding })),
    })),
  };
}
