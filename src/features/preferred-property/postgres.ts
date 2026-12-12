import type { PoolClient } from "pg";
import type { PostgresDatabase } from "../../db/postgres.ts";
import type { CleanerRow, PickRow, PropertyRow, Rank } from "../../db/types.ts";
import type { ClaimResult, ReleaseResult } from "./claims/index.ts";
import { capForRank, computeLeaderboard, computeScore } from "./ranking/index.ts";
import type { ReviewBatchItem } from "./reviews/index.ts";

function pgError(error: unknown, code: string, constraint?: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code &&
    (!constraint || ("constraint" in error && error.constraint === constraint));
}

interface RankedCleaner {
  cleaner_id: number;
  username: string;
  rank: Rank;
  stars: number[];
}

const CLEANER_SCORES_SQL = `
  SELECT c.user_id AS cleaner_id, u.username, c.rank,
    COALESCE(json_agg(r.stars) FILTER (WHERE r.id IS NOT NULL), '[]') AS stars
  FROM staycrew.cleaners c JOIN staycrew.users u ON u.id = c.user_id
  LEFT JOIN staycrew.reviews r ON r.cleaner_id = c.user_id
    AND r.period = (SELECT max(current.period) FROM staycrew.reviews current WHERE current.cleaner_id = c.user_id)
  GROUP BY c.user_id, u.username, c.rank`;

/** PostgreSQL queries and transactions for property selection and cleaner performance. */
export class PreferredPropertyPostgres {
  private readonly db: PostgresDatabase;
  constructor(db: PostgresDatabase) { this.db = db; }

  async getMyStatus(userId: number) {
    // One statement provides one consistent snapshot of rank, score and picks.
    const row = (await this.db.query<{
      username: string; rank: Rank; stars: number[];
      picks: { id: number; property_id: number; slot: number }[];
    }>(`SELECT u.username, c.rank,
      COALESCE((SELECT json_agg(r.stars) FROM staycrew.reviews r WHERE r.cleaner_id = c.user_id
        AND r.period = (SELECT max(current.period) FROM staycrew.reviews current WHERE current.cleaner_id = c.user_id)), '[]') AS stars,
      COALESCE((SELECT json_agg(json_build_object('id', p.id, 'property_id', p.property_id, 'slot', p.slot) ORDER BY p.slot)
        FROM staycrew.picks p WHERE p.cleaner_id = c.user_id), '[]') AS picks
      FROM staycrew.cleaners c JOIN staycrew.users u ON u.id = c.user_id WHERE c.user_id = $1`, [userId])).rows[0];
    if (!row) return undefined;
    return {
      username: row.username, rank: row.rank, score: computeScore(row.stars.map((stars) => ({ stars }))),
      picks: row.picks, slots_remaining: capForRank(row.rank) - row.picks.length,
    };
  }

  async getLeaderboard() {
    const order: Record<Rank, number> = { legend: 0, awesome: 1, normal: 2 };
    const rows = (await this.db.query<RankedCleaner>(CLEANER_SCORES_SQL)).rows;
    return rows.map(({ stars, ...row }) => ({ ...row, score: computeScore(stars.map((value) => ({ stars: value }))) }))
      .sort((a, b) => order[a.rank] - order[b.rank] || (b.score ?? -1) - (a.score ?? -1) || a.cleaner_id - b.cleaner_id);
  }

  async getProperties() {
    return (await this.db.query<{ id: number; name: string; address: string; owner: string | null }>(
      `SELECT p.id, p.name, p.address, u.username AS owner FROM staycrew.properties p
       LEFT JOIN staycrew.picks pk ON pk.property_id = p.id
       LEFT JOIN staycrew.users u ON u.id = pk.cleaner_id ORDER BY p.id`,
    )).rows;
  }

  async createProperty(name: string, address: string): Promise<PropertyRow> {
    return (await this.db.query<PropertyRow>(
      "INSERT INTO staycrew.properties (name, address) VALUES ($1, $2) RETURNING *", [name, address],
    )).rows[0];
  }

  async propertyNameTaken(name: string, excludeId = -1): Promise<boolean> {
    return (await this.db.query("SELECT 1 FROM staycrew.properties WHERE lower(trim(name)) = lower(trim($1)) AND id <> $2", [name, excludeId])).rows.length > 0;
  }

  async propertyLabel(propertyId: number): Promise<string> {
    const row = (await this.db.query<{ name: string }>("SELECT name FROM staycrew.properties WHERE id = $1", [propertyId])).rows[0];
    return row ? `property ${propertyId} "${row.name}"` : `property ${propertyId}`;
  }

  async getReviewsSummary() {
    const row = (await this.db.query<{
      period: string | null; total_reviews: number; cleaners_reviewed: number; average_stars: number | null;
    }>(`SELECT max(period) AS period, count(*) AS total_reviews,
      count(DISTINCT cleaner_id) AS cleaners_reviewed, avg(stars) AS average_stars
      FROM staycrew.reviews WHERE period = (SELECT max(period) FROM staycrew.reviews)`)).rows[0];
    return { ...row, average_stars: row.average_stars === null ? null : Math.round(row.average_stars * 100) / 100 };
  }

  async claimProperty(userId: number, propertyId: number): Promise<ClaimResult> {
    try {
      return await this.db.transaction(async (client): Promise<ClaimResult> => {
        // Both capacity and slot choice happen after the same cleaner lock.
        const cleaner = (await client.query<CleanerRow>(
          "SELECT * FROM staycrew.cleaners WHERE user_id = $1 FOR UPDATE", [userId],
        )).rows[0];
        if (!cleaner) return { ok: false, reason: "forbidden" };
        const property = await client.query("SELECT id FROM staycrew.properties WHERE id = $1", [propertyId]);
        if (!property.rows[0]) return { ok: false, reason: "property-not-found" };
        const picks = (await client.query<{ slot: number }>("SELECT slot FROM staycrew.picks WHERE cleaner_id = $1", [userId])).rows;
        if (picks.length >= capForRank(cleaner.rank)) return { ok: false, reason: "no-free-slot" };
        const used = new Set(picks.map((pick) => pick.slot));
        let slot = 1;
        while (used.has(slot)) slot++;
        const pick = (await client.query<PickRow>(
          "INSERT INTO staycrew.picks (cleaner_id, property_id, slot) VALUES ($1, $2, $3) RETURNING *", [userId, propertyId, slot],
        )).rows[0];
        return { ok: true, pick };
      });
    } catch (error) {
      if (pgError(error, "23505", "picks_property_id_key")) return { ok: false, reason: "already-claimed" };
      if (pgError(error, "23503", "picks_property_id_fkey")) return { ok: false, reason: "property-not-found" };
      throw error;
    }
  }

  async releaseProperty(userId: number, pickId: number): Promise<ReleaseResult> {
    return this.db.transaction(async (client): Promise<ReleaseResult> => {
      const pick = (await client.query<PickRow>("SELECT * FROM staycrew.picks WHERE id = $1", [pickId])).rows[0];
      if (!pick) return { ok: false, reason: "not-found" };
      if (pick.cleaner_id !== userId) return { ok: false, reason: "forbidden" };
      await client.query("SELECT user_id FROM staycrew.cleaners WHERE user_id = $1 FOR UPDATE", [userId]);
      const deleted = (await client.query<PickRow>("DELETE FROM staycrew.picks WHERE id = $1 AND cleaner_id = $2 RETURNING *", [pickId, userId])).rows[0];
      return deleted ? { ok: true, pick: deleted } : { ok: false, reason: "not-found" };
    });
  }

  async overrideRank(cleanerId: number, rank: Rank): Promise<CleanerRow | undefined> {
    if (!["legend", "awesome", "normal"].includes(rank)) throw new Error("Invalid cleaner rank");
    return this.db.transaction(async (client) => {
      const cleaner = await client.query("SELECT user_id FROM staycrew.cleaners WHERE user_id = $1 FOR UPDATE", [cleanerId]);
      if (!cleaner.rows[0]) return undefined;
      await client.query("DELETE FROM staycrew.picks WHERE cleaner_id = $1 AND slot > $2", [cleanerId, capForRank(rank)]);
      return (await client.query<CleanerRow>("UPDATE staycrew.cleaners SET rank = $1 WHERE user_id = $2 RETURNING *", [rank, cleanerId])).rows[0];
    });
  }

  async applyReviewBatch(items: ReviewBatchItem[]): Promise<void> {
    if (!items.every((item) => Number.isSafeInteger(item.cleaner_id) && item.cleaner_id > 0 &&
      Number.isInteger(item.stars) && item.stars >= 1 && item.stars <= 5)) throw new Error("Invalid review batch");
    const period = new Date().toISOString().slice(0, 7);
    await this.db.transaction(async (client) => {
      await client.query("SELECT user_id FROM staycrew.cleaners ORDER BY user_id FOR UPDATE");
      for (const item of items) await client.query("INSERT INTO staycrew.reviews (cleaner_id, stars, period) VALUES ($1, $2, $3)",
        [item.cleaner_id, item.stars, period]);
      await this.recompute(client);
    });
  }

  async deleteCleaner(cleanerId: number): Promise<boolean> {
    return this.db.transaction(async (client) => {
      const cleaners = (await client.query<{ user_id: number }>("SELECT user_id FROM staycrew.cleaners ORDER BY user_id FOR UPDATE")).rows;
      if (!cleaners.some((row) => row.user_id === cleanerId)) return false;
      await client.query("DELETE FROM staycrew.picks WHERE cleaner_id = $1", [cleanerId]);
      await client.query("DELETE FROM staycrew.reviews WHERE cleaner_id = $1", [cleanerId]);
      await client.query("DELETE FROM staycrew.assistant_usage WHERE user_id = $1", [cleanerId]);
      await client.query("DELETE FROM staycrew.cleaners WHERE user_id = $1", [cleanerId]);
      await client.query("DELETE FROM staycrew.users WHERE id = $1", [cleanerId]);
      await this.recompute(client);
      return true;
    });
  }

  private async recompute(client: PoolClient): Promise<void> {
    const cleaners = (await client.query<RankedCleaner>(CLEANER_SCORES_SQL)).rows;
    const ranks = computeLeaderboard(cleaners.map((row) => ({ cleanerId: row.cleaner_id, reviews: row.stars.map((stars) => ({ stars })) })));
    for (const entry of ranks) {
      await client.query("UPDATE staycrew.cleaners SET rank = $1 WHERE user_id = $2", [entry.rank, entry.cleanerId]);
      await client.query("DELETE FROM staycrew.picks WHERE cleaner_id = $1 AND slot > $2", [entry.cleanerId, capForRank(entry.rank)]);
    }
  }
}
