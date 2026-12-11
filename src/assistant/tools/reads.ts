import { getLeaderboard, getMyStatus } from "../../features/preferred-property/cleaners/index.ts";
import type { ApplicationDatabase } from "../../db/postgres.ts";
import { getPropertiesList } from "../../features/preferred-property/properties/index.ts";
import { getReviewsSummary } from "../../features/preferred-property/reviews/index.ts";

import type { RunToolContext } from "./context.ts";

/** Score absence is not review absence. Keep public HTTP response shapes stable. */
async function activeReviewCount(db: ApplicationDatabase, cleanerId: number): Promise<number> {
  const row = await db.prepare(`SELECT count(*) AS count FROM reviews WHERE cleaner_id = ?
    AND period = (SELECT max(period) FROM reviews WHERE cleaner_id = ?)`).get(cleanerId, cleanerId) as { count: number };
  return row.count;
}

export async function runReadTool(name: string, ctx: RunToolContext): Promise<unknown> {
  switch (name) {
    case "get_my_status":
      {
        const status = await getMyStatus(ctx.db, ctx.userId);
        return status ? { ...status, active_review_count: await activeReviewCount(ctx.db, ctx.userId) } : undefined;
      }
    case "get_leaderboard":
      {
        const rows = await getLeaderboard(ctx.db);
        const counts = await ctx.db.prepare(`SELECT cleaner_id, count(*) AS count FROM reviews r
          WHERE period = (SELECT max(period) FROM reviews latest WHERE latest.cleaner_id = r.cleaner_id)
          GROUP BY cleaner_id`).all() as { cleaner_id: number; count: number }[];
        const byCleaner = new Map(counts.map((row) => [row.cleaner_id, row.count]));
        return rows.map((row) => ({ ...row, active_review_count: byCleaner.get(row.cleaner_id) ?? 0 }));
      }
    case "get_properties":
      return getPropertiesList(ctx.db);
    case "get_reviews_summary":
      return getReviewsSummary(ctx.db);
    default: throw new Error(`Unknown read tool "${name}"`);
  }
}
