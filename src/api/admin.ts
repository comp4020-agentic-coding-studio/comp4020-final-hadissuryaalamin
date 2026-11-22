// Admin API routes: epic.md "API surface" (admin-only section) and task
// 004. Routing + transaction wiring only — auth comes from task 002
// (requireRole), scoring/ranking math from task 003 (ranking/*). No Fastify
// server instance exists yet (task 006); this module exports a plugin
// function for that task to `app.register(...)`.

import type Database from "better-sqlite3";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createCleanerAccount, requireRole } from "../auth/index.ts";
import { broadcast } from "../realtime/broadcast.ts";
import { getUsageSummary } from "../assistant/usage.ts";
import {
  activePeriod,
  capForRank,
  computeLeaderboard,
  slotsToDrop,
  type CleanerForLeaderboard,
  type PeriodedReview,
  type Rank,
} from "../ranking/index.ts";
import type { CleanerRow, PropertyRow } from "../db/types.ts";
import { actorLabel, audit, type Outcome } from "../audit.ts";
import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { PostgresRepository } from "../db/postgres-repository.ts";
import { isForeignKeyViolation, isUniqueViolation } from "../db/errors.ts";

async function usernameOf(db: ApplicationDatabase, userId: number): Promise<string> {
  const row = await db.prepare("SELECT username FROM users WHERE id = ?").get(userId) as { username: string } | undefined;
  return row ? row.username : `cleaner ${userId}`;
}

/** "YYYY-MM" for right now — the active review-batch period. */
function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

export interface ReviewBatchItem {
  cleaner_id: number;
  stars: number;
}

function isReviewBatchItem(value: unknown): value is ReviewBatchItem {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return Number.isSafeInteger(v.cleaner_id) && Number(v.cleaner_id) > 0 &&
    Number.isInteger(v.stars) && Number(v.stars) >= 1 && Number(v.stars) <= 5;
}

/** True if another property already has this name, ignoring case and surrounding spaces. */
export function propertyNameTaken(db: Database.Database, name: string, excludeId?: number): boolean;
export function propertyNameTaken(db: PostgresDatabase, name: string, excludeId?: number): Promise<boolean>;
export function propertyNameTaken(db: ApplicationDatabase, name: string, excludeId?: number): boolean | Promise<boolean>;
export function propertyNameTaken(db: ApplicationDatabase, name: string, excludeId?: number): boolean | Promise<boolean> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).propertyNameTaken(name, excludeId);
  return (
    db
      .prepare("SELECT 1 FROM properties WHERE lower(trim(name)) = lower(trim(?)) AND id != ?")
      .get(name, excludeId ?? -1) !== undefined
  );
}

/** Inserts a property row and returns it — the body of `POST /api/properties`,
 * extracted so the assistant's `propose_create_properties_from_file` /
 * `execute_pending_action` path (task 004) can call it directly. */
export function createProperty(db: Database.Database, name: string, address: string): PropertyRow;
export function createProperty(db: PostgresDatabase, name: string, address: string): Promise<PropertyRow>;
export function createProperty(db: ApplicationDatabase, name: string, address: string): PropertyRow | Promise<PropertyRow>;
export function createProperty(db: ApplicationDatabase, name: string, address: string): PropertyRow | Promise<PropertyRow> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).createProperty(name, address);
  const result = db.prepare("INSERT INTO properties (name, address) VALUES (?, ?)").run(name, address);
  return db.prepare("SELECT * FROM properties WHERE id = ?").get(result.lastInsertRowid) as PropertyRow;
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
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).applyReviewBatch(items).then(() => { db.afterCommit(() => broadcast({ type: "ranks:changed" })); });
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
function recomputeAndApply(db: Database.Database): void {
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
function applyCapDrops(db: Database.Database, cleanerId: number, rank: Rank): void {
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
type ReviewsSummary = Awaited<ReturnType<PostgresRepository["getReviewsSummary"]>>;
export function getReviewsSummary(db: Database.Database): ReviewsSummary;
export function getReviewsSummary(db: PostgresDatabase): Promise<ReviewsSummary>;
export function getReviewsSummary(db: ApplicationDatabase): ReviewsSummary | Promise<ReviewsSummary>;
export function getReviewsSummary(db: ApplicationDatabase): ReviewsSummary | Promise<ReviewsSummary> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).getReviewsSummary();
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

export default async function adminRoutes(app: FastifyInstance, opts: { db: ApplicationDatabase }): Promise<void> {
  const { db } = opts;
  const adminOnly = { preHandler: requireRole("admin") };
  const log = async (request: FastifyRequest, action: string, outcome: Outcome, detail: string) =>
    audit({ ...await actorLabel(db, request.session!.user_id), via: "web", action, outcome, detail });

  app.post<{ Body: { name: string; address: string } }>(
    "/api/properties",
    adminOnly,
    async (request, reply) => {
      const { name, address } = request.body ?? ({} as { name: string; address: string });
      if (typeof name !== "string" || typeof address !== "string") {
        return reply.code(400).send({ error: "name and address are required" });
      }
      if (await propertyNameTaken(db, name)) {
        await log(request, "create-property", "refused", `"${name}" (name taken)`);
        return reply.code(409).send({ error: `A property named "${name.trim()}" already exists.` });
      }
      let row: PropertyRow;
      try { row = await createProperty(db, name, address); }
      catch (error) {
        if (isUniqueViolation(error)) return reply.code(409).send({ error: `A property named "${name.trim()}" already exists.` });
        throw error;
      }
      await log(request, "create-property", "ok", `property ${row.id} "${row.name}"`);
      return reply.code(201).send(row);
    },
  );

  app.put<{ Params: { id: string }; Body: { name?: string; address?: string } }>(
    "/api/properties/:id",
    adminOnly,
    async (request, reply) => {
      const id = Number(request.params.id);
      const existing = await db.prepare("SELECT * FROM properties WHERE id = ?").get(id) as
        | PropertyRow
        | undefined;
      if (!existing) {
        return reply.code(404).send({ error: "Not found" });
      }
      const name = request.body?.name ?? existing.name;
      const address = request.body?.address ?? existing.address;
      if (await propertyNameTaken(db, name, id)) {
        await log(request, "edit-property", "refused", `property ${id} -> "${name}" (name taken)`);
        return reply.code(409).send({ error: `A property named "${name.trim()}" already exists.` });
      }
      try { await db.prepare("UPDATE properties SET name = ?, address = ? WHERE id = ?").run(name, address, id); }
      catch (error) {
        if (isUniqueViolation(error)) return reply.code(409).send({ error: `A property named "${name.trim()}" already exists.` });
        throw error;
      }
      const row = await db.prepare("SELECT * FROM properties WHERE id = ?").get(id) as PropertyRow;
      await log(request, "edit-property", "ok", `property ${id} "${existing.name}" -> "${row.name}", ${row.address}`);
      return reply.send(row);
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/properties/:id",
    adminOnly,
    async (request, reply) => {
      const id = Number(request.params.id);
      const existing = await db.prepare("SELECT * FROM properties WHERE id = ?").get(id) as
        | PropertyRow
        | undefined;
      if (!existing) {
        return reply.code(404).send({ error: "Not found" });
      }
      try { await db.prepare("DELETE FROM properties WHERE id = ?").run(id); }
      catch (error) {
        if (isForeignKeyViolation(error)) return reply.code(409).send({ error: "Release this property's claim before deleting it." });
        throw error;
      }
      await log(request, "delete-property", "ok", `property ${id} "${existing.name}"`);
      return reply.code(204).send();
    },
  );

  app.post<{ Body: { username: string; password: string } }>(
    "/api/cleaners",
    adminOnly,
    async (request, reply) => {
      const { username, password } = request.body ?? ({} as { username: string; password: string });
      if (typeof username !== "string" || typeof password !== "string") {
        return reply.code(400).send({ error: "username and password are required" });
      }
      try {
        const result = await createCleanerAccount(db, { username, password });
        const row = await db.prepare("SELECT * FROM cleaners WHERE user_id = ?").get(result.user_id) as CleanerRow;
        await log(request, "create-cleaner", "ok", username);
        return reply.code(201).send({ ...result, rank: row.rank });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        await log(request, "create-cleaner", "refused", `${username} (username taken)`);
        return reply.code(409).send({ error: "Username already taken" });
      }
    },
  );

  app.post<{ Body: unknown }>(
    "/api/reviews/batch",
    adminOnly,
    async (request, reply) => {
      const body = request.body;
      if (!Array.isArray(body) || !body.every(isReviewBatchItem)) {
        return reply.code(400).send({ error: "Body must be an array of {cleaner_id, stars}" });
      }
      const period = currentPeriod();
      try { await applyReviewBatch(db, body); }
      catch (error) {
        if (isForeignKeyViolation(error)) return reply.code(400).send({ error: "A cleaner in this batch no longer exists." });
        throw error;
      }
      await log(request, "review-batch", "ok", `${body.length} review(s) for ${period}`);

      return reply.code(200).send({ period, count: body.length });
    },
  );

  app.post<{ Params: { id: string }; Body: { rank: string } }>(
    "/api/cleaners/:id/rank",
    adminOnly,
    async (request, reply) => {
      const cleanerId = Number(request.params.id);
      const rank = request.body?.rank;
      if (rank !== "legend" && rank !== "awesome" && rank !== "normal") {
        return reply.code(400).send({ error: "rank must be legend, awesome, or normal" });
      }
      const existing = await db.prepare("SELECT * FROM cleaners WHERE user_id = ?").get(cleanerId) as
        | CleanerRow
        | undefined;
      if (!existing) {
        return reply.code(404).send({ error: "Not found" });
      }

      if (db instanceof PostgresDatabase) {
        const row = await new PostgresRepository(db).overrideRank(cleanerId, rank);
        if (!row) return reply.code(404).send({ error: "Not found" });
        broadcast({ type: "ranks:changed" });
        await log(request, "set-rank", "ok", `${await usernameOf(db, cleanerId)} ${existing.rank} -> ${rank}`);
        return reply.send(row);
      }
      const run = db.transaction((newRank: Rank) => {
        db.prepare("UPDATE cleaners SET rank = ? WHERE user_id = ?").run(newRank, cleanerId);
        applyCapDrops(db, cleanerId, newRank);
      });
      run(rank as Rank);
      broadcast({ type: "ranks:changed" });
      await log(request, "set-rank", "ok", `${await usernameOf(db, cleanerId)} ${existing.rank} -> ${rank}`);

      const row = db.prepare("SELECT * FROM cleaners WHERE user_id = ?").get(cleanerId) as CleanerRow;
      return reply.send(row);
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/cleaners/:id",
    adminOnly,
    async (request, reply) => {
      const cleanerId = Number(request.params.id);
      const existing = await db.prepare("SELECT * FROM cleaners WHERE user_id = ?").get(cleanerId) as
        | CleanerRow
        | undefined;
      if (!existing) {
        return reply.code(404).send({ error: "Not found" });
      }

      // Children first (no ON DELETE CASCADE on these FKs), then the
      // leaderboard is recomputed over the now-smaller cleaner pool —
      // removing someone can shift the legend/awesome cap boundary.
      const name = await usernameOf(db, cleanerId);
      if (db instanceof PostgresDatabase) {
        const deleted = await new PostgresRepository(db).deleteCleaner(cleanerId);
        if (!deleted) return reply.code(404).send({ error: "Not found" });
        broadcast({ type: "ranks:changed" });
        await log(request, "delete-cleaner", "ok", name);
        return reply.code(204).send();
      }
      const run = db.transaction((id: number) => {
        db.prepare("DELETE FROM picks WHERE cleaner_id = ?").run(id);
        db.prepare("DELETE FROM reviews WHERE cleaner_id = ?").run(id);
        db.prepare("DELETE FROM assistant_usage WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM cleaners WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM users WHERE id = ?").run(id);
        recomputeAndApply(db);
      });
      run(cleanerId);
      await log(request, "delete-cleaner", "ok", name);

      return reply.code(204).send();
    },
  );

  const SLACK_ID_PATTERN = /^[UW][A-Z0-9]{2,}$/;
  const slackRowFor = db.prepare(
    "SELECT c.user_id AS user_id, u.username AS username, c.slack_user_id AS slack_user_id " +
      "FROM cleaners c JOIN users u ON u.id = c.user_id WHERE c.user_id = ?",
  );

  app.get("/api/cleaners/slack", adminOnly, async (_request: FastifyRequest, reply: FastifyReply) => {
    const rows = await db
      .prepare(
        "SELECT c.user_id AS user_id, u.username AS username, c.slack_user_id AS slack_user_id " +
          "FROM cleaners c JOIN users u ON u.id = c.user_id ORDER BY u.username",
      )
      .all();
    return reply.send(rows);
  });

  app.post<{ Params: { id: string }; Body: { slack_user_id?: string | null } }>(
    "/api/cleaners/:id/slack",
    adminOnly,
    async (request, reply) => {
      const cleanerId = Number(request.params.id);
      const raw = request.body?.slack_user_id;
      if (raw !== null && raw !== undefined && typeof raw !== "string") {
        return reply.code(400).send({ error: "Slack member ID should look like U0123ABCD" });
      }
      const trimmed = typeof raw === "string" ? raw.trim() : "";
      const slackId = trimmed === "" ? null : trimmed;
      if (slackId !== null && !SLACK_ID_PATTERN.test(slackId)) {
        return reply.code(400).send({ error: "Slack member ID should look like U0123ABCD" });
      }

      const existing = await db.prepare("SELECT user_id FROM cleaners WHERE user_id = ?").get(cleanerId);
      if (!existing) {
        return reply.code(404).send({ error: "Not found" });
      }

      if (slackId !== null) {
        const clash = await db
          .prepare(
            "SELECT u.username AS username FROM cleaners c JOIN users u ON u.id = c.user_id " +
              "WHERE c.slack_user_id = ? AND c.user_id != ?",
          )
          .get(slackId, cleanerId) as { username: string } | undefined;
        if (clash) {
          return reply
            .code(409)
            .send({ error: `That Slack member ID is already linked to ${clash.username}` });
        }
      }

      try { await db.prepare("UPDATE cleaners SET slack_user_id = ? WHERE user_id = ?").run(slackId, cleanerId); }
      catch (error) {
        if (isUniqueViolation(error)) return reply.code(409).send({ error: "That Slack member ID is already linked to another cleaner." });
        throw error;
      }
      await log(request, "link-slack", "ok", `${await usernameOf(db, cleanerId)} -> ${slackId ?? "unlinked"}`);
      return reply.send(await slackRowFor.get(cleanerId));
    },
  );

  app.get("/api/reviews/summary", adminOnly, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await getReviewsSummary(db));
  });

  app.get("/api/assistant/usage", adminOnly, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await getUsageSummary(db));
  });
}
