import type Database from "better-sqlite3";
import { PreferredPropertyPostgres } from "../postgres.ts";
import { PostgresDatabase, type ApplicationDatabase } from "../../../db/postgres.ts";
import type { CleanerRow, CleanerStatus, PickRow } from "../../../db/types.ts";
import { activePeriod, capForRank, computeScore, type PeriodedReview, type Rank } from "../ranking/index.ts";

/** Order used to sort the leaderboard response by tier (legend first). */
const RANK_ORDER: Record<Rank, number> = { legend: 0, awesome: 1, normal: 2 };

/** A cleaner's reviews, filtered to the active period, scored (null if <5). */
function scoreForCleaner(db: Database.Database, cleanerId: number): number | null {
  const reviews = db
    .prepare("SELECT stars, period FROM reviews WHERE cleaner_id = ?")
    .all(cleanerId) as PeriodedReview[];
  const active = activePeriod(reviews);
  return computeScore(active.map((r) => ({ stars: r.stars })));
}

/** Body of `GET /api/me`: a cleaner's own status, or undefined if no cleaner row. */
export function getMyStatus(db: Database.Database, userId: number): CleanerStatus | undefined;
export function getMyStatus(db: PostgresDatabase, userId: number): Promise<CleanerStatus | undefined>;
export function getMyStatus(db: ApplicationDatabase, userId: number): CleanerStatus | undefined | Promise<CleanerStatus | undefined>;
export function getMyStatus(db: ApplicationDatabase, userId: number): CleanerStatus | undefined | Promise<CleanerStatus | undefined> {
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).getMyStatus(userId);
  const cleaner = db.prepare("SELECT * FROM cleaners WHERE user_id = ?").get(userId) as
    | CleanerRow
    | undefined;
  if (!cleaner) {
    return undefined;
  }

  const score = scoreForCleaner(db, userId);
  const picks = db
    .prepare("SELECT * FROM picks WHERE cleaner_id = ? ORDER BY slot")
    .all(userId) as PickRow[];
  const cap = capForRank(cleaner.rank);
  const user = db.prepare("SELECT username FROM users WHERE id = ?").get(userId) as
    | { username: string }
    | undefined;

  return {
    username: user?.username ?? null,
    rank: cleaner.rank,
    score,
    picks: picks.map((p) => ({ id: p.id, property_id: p.property_id, slot: p.slot })),
    slots_remaining: cap - picks.length,
  };
}

/** Body of `GET /api/leaderboard`: every cleaner, ranked and sorted. */
type Leaderboard = Awaited<ReturnType<PreferredPropertyPostgres["getLeaderboard"]>>;
export function getLeaderboard(db: Database.Database): Leaderboard;
export function getLeaderboard(db: PostgresDatabase): Promise<Leaderboard>;
export function getLeaderboard(db: ApplicationDatabase): Leaderboard | Promise<Leaderboard>;
export function getLeaderboard(db: ApplicationDatabase): Leaderboard | Promise<Leaderboard> {
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).getLeaderboard();
  const rows = db
    .prepare(
      "SELECT c.user_id AS cleaner_id, c.rank, u.username FROM cleaners c JOIN users u ON u.id = c.user_id",
    )
    .all() as { cleaner_id: number; rank: Rank; username: string }[];

  const entries = rows.map((r) => ({
    cleaner_id: r.cleaner_id,
    username: r.username,
    rank: r.rank,
    score: scoreForCleaner(db, r.cleaner_id),
  }));

  entries.sort((a, b) => {
    if (RANK_ORDER[a.rank] !== RANK_ORDER[b.rank]) return RANK_ORDER[a.rank] - RANK_ORDER[b.rank];
    if (a.score !== b.score) return (b.score ?? -1) - (a.score ?? -1);
    return a.cleaner_id - b.cleaner_id;
  });

  return entries;
}
