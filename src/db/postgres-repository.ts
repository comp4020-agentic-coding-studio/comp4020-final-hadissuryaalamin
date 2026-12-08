import type { PoolClient } from "pg";
import { PostgresDatabase } from "./postgres.ts";
import type { CleanerRow, PickRow, PropertyRow, Rank, UserRow } from "./types.ts";
import { capForRank, computeLeaderboard, computeScore } from "../ranking/index.ts";
import { hashPassword, verifyPassword } from "../auth/password.ts";
import type { ClaimResult, ReleaseResult } from "../claims/index.ts";
import type { ReviewBatchItem } from "../reviews/index.ts";
import type { RecordUsageArgs, UsageSummary } from "../assistant/usage.ts";
import { STOCK_ITEM_COLUMNS, type ItemFilter, type ItemRecord, type StockItem, type StocktakeType } from "../stock/catalogue.ts";
import type { OpenStocktakeSession, SaveCountResult, StartSessionResult, StockCount, StocktakeSession } from "../stock/sessions.ts";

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

/** Asynchronous PostgreSQL business operations, shared by future HTTP/agent callers. */
export class PostgresRepository {
  readonly db: PostgresDatabase;
  constructor(db: PostgresDatabase) { this.db = db; }

  async findUser(username: string): Promise<UserRow | undefined> {
    return (await this.db.query<UserRow>("SELECT * FROM staycrew.users WHERE username = $1", [username])).rows[0];
  }

  async seedAdmin(username: string | undefined, password: string | undefined) {
    if (!username || !password) return { seeded: false };
    // Serialize bootstrap across function instances without rotating imported accounts.
    return this.db.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(8020, 1)");
      if ((await client.query("SELECT id FROM staycrew.users WHERE role = 'admin' LIMIT 1")).rows[0]) return { seeded: false };
      const hash = await hashPassword(password);
      await client.query("INSERT INTO staycrew.users (username, password_hash, role) VALUES ($1, $2, 'admin')", [username, hash]);
      return { seeded: true, username };
    });
  }

  async authenticate(username: string, password: string) {
    const user = await this.findUser(username);
    if (!user || !await verifyPassword(password, user.password_hash)) return undefined;
    return { user_id: user.id, username: user.username, role: user.role };
  }

  async createCleaner(username: string, password: string) {
    const hash = await hashPassword(password);
    return this.createCleanerHash(username, hash);
  }

  async createCleanerHash(username: string, hash: string) {
    return this.db.transaction(async (client) => {
      const user = (await client.query<{ id: number }>(
        "INSERT INTO staycrew.users (username, password_hash, role) VALUES ($1, $2, 'cleaner') RETURNING id", [username, hash],
      )).rows[0];
      await client.query("INSERT INTO staycrew.cleaners (user_id) VALUES ($1)", [user.id]);
      return { user_id: user.id, username };
    });
  }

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

  async actorLabel(userId: number): Promise<{ actor: string; role: string }> {
    const row = (await this.db.query<{ username: string; role: string }>("SELECT username, role FROM staycrew.users WHERE id = $1", [userId])).rows[0];
    return row ? { actor: row.username, role: row.role } : { actor: `user#${userId}`, role: "unknown" };
  }

  async getReviewsSummary() {
    const row = (await this.db.query<{
      period: string | null; total_reviews: number; cleaners_reviewed: number; average_stars: number | null;
    }>(`SELECT max(period) AS period, count(*) AS total_reviews,
      count(DISTINCT cleaner_id) AS cleaners_reviewed, avg(stars) AS average_stars
      FROM staycrew.reviews WHERE period = (SELECT max(period) FROM staycrew.reviews)`)).rows[0];
    return { ...row, average_stars: row.average_stars === null ? null : Math.round(row.average_stars * 100) / 100 };
  }

  async recordUsage(args: RecordUsageArgs): Promise<void> {
    await this.db.query("INSERT INTO staycrew.assistant_usage (user_id, input_tokens, output_tokens) VALUES ($1, $2, $3)",
      [args.userId, args.inputTokens, args.outputTokens]);
  }

  async getUsageSummary(): Promise<UsageSummary> {
    return (await this.db.query<UsageSummary>(`SELECT count(*) AS "totalRequests",
      coalesce(sum(input_tokens), 0) AS "totalInputTokens", coalesce(sum(output_tokens), 0) AS "totalOutputTokens",
      min(created_at) AS since FROM staycrew.assistant_usage`)).rows[0];
  }

  async hasToolAccess(userId: number, slug: string): Promise<boolean> {
    return (await this.db.query("SELECT 1 FROM staycrew.tool_access WHERE user_id = $1 AND tool_slug = $2", [userId, slug])).rows.length > 0;
  }

  async grantTool(userId: number, slug: string, toolRole: string): Promise<void> {
    await this.db.query(`INSERT INTO staycrew.tool_access (user_id, tool_slug, tool_role) VALUES ($1, $2, $3)
      ON CONFLICT (user_id, tool_slug) DO UPDATE SET tool_role = EXCLUDED.tool_role`, [userId, slug, toolRole]);
  }

  async revokeTool(userId: number, slug: string): Promise<void> {
    await this.db.query("DELETE FROM staycrew.tool_access WHERE user_id = $1 AND tool_slug = $2", [userId, slug]);
  }

  async grantsFor(userId: number): Promise<string[]> {
    return (await this.db.query<{ tool_slug: string }>(
      "SELECT tool_slug FROM staycrew.tool_access WHERE user_id = $1 ORDER BY tool_slug", [userId])).rows.map((row) => row.tool_slug);
  }

  async listStockItems(filter: ItemFilter): Promise<StockItem[]> {
    const where: string[] = [];
    const args: unknown[] = [];
    if (!filter.includeInactive) where.push("active");
    if (filter.type) { args.push(filter.type); where.push(`stocktake_type = $${args.length}`); }
    if (filter.category) { args.push(filter.category); where.push(`category = $${args.length}`); }
    return (await this.db.query<StockItem>(
      `SELECT ${STOCK_ITEM_COLUMNS} FROM staycrew.stock_items ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY lower(category), lower(name), id`, args)).rows;
  }

  async getStockItem(id: number): Promise<StockItem | undefined> {
    return (await this.db.query<StockItem>(`SELECT ${STOCK_ITEM_COLUMNS} FROM staycrew.stock_items WHERE id = $1`, [id])).rows[0];
  }

  async createStockItem(item: ItemRecord): Promise<StockItem> {
    return (await this.db.query<StockItem>(
      `INSERT INTO staycrew.stock_items (name, category, unit, par, par_unit, supplier, stocktake_type, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${STOCK_ITEM_COLUMNS}`,
      [item.name, item.category, item.unit, item.par, item.par_unit, item.supplier, item.stocktake_type, item.active])).rows[0]!;
  }

  async updateStockItem(id: number, item: ItemRecord): Promise<StockItem | undefined> {
    return (await this.db.query<StockItem>(
      `UPDATE staycrew.stock_items SET name = $1, category = $2, unit = $3, par = $4, par_unit = $5, supplier = $6,
         stocktake_type = $7, active = $8 WHERE id = $9 RETURNING ${STOCK_ITEM_COLUMNS}`,
      [item.name, item.category, item.unit, item.par, item.par_unit, item.supplier, item.stocktake_type, item.active, id])).rows[0];
  }

  async startStockSession(type: StocktakeType, userId: number): Promise<StartSessionResult> {
    while (true) {
      const inserted = (await this.db.query<StocktakeSession>(
        `INSERT INTO staycrew.stocktake_sessions (type, counted_by) VALUES ($1, $2)
         ON CONFLICT (type) WHERE status = 'open' DO NOTHING RETURNING *`, [type, userId])).rows[0];
      if (inserted) return { ok: true, session: inserted };
      // A separate statement can see the winning insert after a concurrent start.
      const open = (await this.db.query<StocktakeSession>(
        "SELECT * FROM staycrew.stocktake_sessions WHERE type = $1 AND status = 'open'", [type])).rows[0];
      if (open) return { ok: false, reason: "already-open", session: open };
      // The winner finished before the lookup. Try to start a new session.
    }
  }

  async getOpenStockSession(type: StocktakeType): Promise<OpenStocktakeSession | undefined> {
    const session = (await this.db.query<OpenStocktakeSession>(
      `SELECT s.*, COALESCE((SELECT json_agg(c ORDER BY c.item_id) FROM staycrew.stock_counts c
         WHERE c.session_id = s.id), '[]') AS counts
       FROM staycrew.stocktake_sessions s WHERE s.type = $1 AND s.status = 'open'`, [type])).rows[0];
    if (session) for (const count of session.counts) count.counted_at = new Date(count.counted_at).toISOString();
    return session;
  }

  async saveStockCount(sessionId: number, itemId: number, quantity: number): Promise<SaveCountResult> {
    return this.db.transaction(async (client) => {
      // Keep the session open and the item's type stable until the upsert commits.
      const session = (await client.query<Pick<StocktakeSession, "type" | "status">>(
        "SELECT type, status FROM staycrew.stocktake_sessions WHERE id = $1 FOR SHARE", [sessionId])).rows[0];
      if (!session) return { ok: false, reason: "session-not-found" };
      if (session.status === "finished") return { ok: false, reason: "finished" };
      const item = (await client.query<{ stocktake_type: StocktakeType }>(
        "SELECT stocktake_type FROM staycrew.stock_items WHERE id = $1 FOR SHARE", [itemId])).rows[0];
      if (!item) return { ok: false, reason: "item-not-found" };
      if (item.stocktake_type !== session.type) return { ok: false, reason: "wrong-type" };
      const count = (await client.query<StockCount>(
        `INSERT INTO staycrew.stock_counts (session_id, item_id, quantity) VALUES ($1, $2, $3)
         ON CONFLICT (session_id, item_id) DO UPDATE SET quantity = EXCLUDED.quantity, counted_at = clock_timestamp()
         RETURNING *`, [sessionId, itemId, quantity])).rows[0]!;
      return { ok: true, count };
    });
  }

  async finishStockSession(sessionId: number): Promise<StocktakeSession | undefined> {
    const finished = (await this.db.query<StocktakeSession>(
      `UPDATE staycrew.stocktake_sessions SET status = 'finished', finished_at = clock_timestamp()
       WHERE id = $1 AND status = 'open' RETURNING *`, [sessionId])).rows[0];
    return finished ?? (await this.db.query<StocktakeSession>("SELECT * FROM staycrew.stocktake_sessions WHERE id = $1", [sessionId])).rows[0];
  }

  async findSlackCleaner(slackUserId: string): Promise<CleanerRow | undefined> {
    return (await this.db.query<CleanerRow>("SELECT * FROM staycrew.cleaners WHERE slack_user_id = $1", [slackUserId])).rows[0];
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
