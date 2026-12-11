import type Database from "better-sqlite3";
import { PreferredPropertyPostgres } from "../postgres.ts";
import { PostgresDatabase, type ApplicationDatabase } from "../../../db/postgres.ts";
import { activePeriod, capForRank, computeLeaderboard, slotsToDrop, type CleanerForLeaderboard, type PeriodedReview, type Rank } from "../ranking/index.ts";
import { broadcast } from "../../../realtime/broadcast.ts";

/** "YYYY-MM" for right now — the active review-batch period. */
export function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

export interface ReviewBatchItem {
  cleaner_id: number;
  stars: number;
}

/**
 * Inserts a batch of reviews for the current period and recomputes/applies
 * ranks — the transaction body of `POST /api/reviews/batch`, extracted so
 * the assistant's `execute_pending_action` (task 004) can run the exact
 * same write path for a `review_batch` proposal.
 */
export function applyReviewBatch(db: Database.Database, items: ReviewBatchItem[]): void;
export function applyReviewBatch(db: PostgresDatabase, items: ReviewBatchItem[]): Promise<void>;
export function applyReviewBatch(db: ApplicationDatabase, items: ReviewBatchItem[]): void | Promise<void>;
export function applyReviewBatch(db: ApplicationDatabase, items: ReviewBatchItem[]): void | Promise<void> {
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).applyReviewBatch(items).then(() => { db.afterCommit(() => broadcast({ type: "ranks:changed" })); });
  const period = currentPeriod();
  const run = db.transaction((rows: ReviewBatchItem[]) => {
    const insert = db.prepare("INSERT INTO reviews (cleaner_id, stars, period) VALUES (?, ?, ?)");
    for (const item of rows) {
      insert.run(item.cleaner_id, item.stars, period);
    }
    recomputeAndApply(db);
  });
  run(items);
}

/**
 * Recomputes the leaderboard over ALL cleaners' active-period reviews,
 * writes the resulting ranks, and drops any now-excess picks (per
 * slotsToDrop) for cleaners whose cap shrank. Caller runs this inside its
 * own `db.transaction(...)`.
 */
export function recomputeAndApply(db: Database.Database): void {
  const cleanerIds = db
    .prepare("SELECT user_id FROM cleaners")
    .all()
    .map((row) => (row as { user_id: number }).user_id);

  const cleanersForLeaderboard: CleanerForLeaderboard[] = cleanerIds.map((cleanerId) => {
    const rows = db
      .prepare("SELECT stars, period FROM reviews WHERE cleaner_id = ?")
      .all(cleanerId) as PeriodedReview[];
    const active = activePeriod(rows);
    return { cleanerId, reviews: active.map((r) => ({ stars: r.stars })) };
  });

  const leaderboard = computeLeaderboard(cleanersForLeaderboard);

  const updateRank = db.prepare("UPDATE cleaners SET rank = ? WHERE user_id = ?");
  for (const entry of leaderboard) {
    updateRank.run(entry.rank, entry.cleanerId);
  }

  for (const entry of leaderboard) {
    applyCapDrops(db, entry.cleanerId, entry.rank);
  }

  broadcast({ type: "ranks:changed" });
}

/** Drops any picks beyond the new cap for one cleaner's new rank. */
export function applyCapDrops(db: Database.Database, cleanerId: number, rank: Rank): void {
  const cap = capForRank(rank);
  const picks = db
    .prepare("SELECT slot FROM picks WHERE cleaner_id = ?")
    .all(cleanerId) as { slot: number }[];
  const drop = slotsToDrop(picks, cap);
  if (drop.length === 0) return;
  const del = db.prepare("DELETE FROM picks WHERE cleaner_id = ? AND slot = ?");
  for (const slot of drop) {
    del.run(cleanerId, slot);
  }
}

/** Body of `GET /api/reviews/summary`: stats for the most recent review period. */
type ReviewsSummary = Awaited<ReturnType<PreferredPropertyPostgres["getReviewsSummary"]>>;
export function getReviewsSummary(db: Database.Database): ReviewsSummary;
export function getReviewsSummary(db: PostgresDatabase): Promise<ReviewsSummary>;
export function getReviewsSummary(db: ApplicationDatabase): ReviewsSummary | Promise<ReviewsSummary>;
export function getReviewsSummary(db: ApplicationDatabase): ReviewsSummary | Promise<ReviewsSummary> {
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).getReviewsSummary();
  const periodRow = db.prepare("SELECT MAX(period) AS period FROM reviews").get() as {
    period: string | null;
  };
  const period = periodRow.period;
  if (!period) {
    return { period: null, total_reviews: 0, cleaners_reviewed: 0, average_stars: null };
  }

  const stats = db
    .prepare(
      "SELECT COUNT(*) AS total, COUNT(DISTINCT cleaner_id) AS cleaners, AVG(stars) AS avg_stars " +
        "FROM reviews WHERE period = ?",
    )
    .get(period) as { total: number; cleaners: number; avg_stars: number | null };

  // Raw average across every review this period — distinct from each
  // cleaner's own computeScore (which drops their single worst review).
  return {
    period,
    total_reviews: stats.total,
    cleaners_reviewed: stats.cleaners,
    average_stars: stats.avg_stars === null ? null : Math.round(stats.avg_stars * 100) / 100,
  };
}
