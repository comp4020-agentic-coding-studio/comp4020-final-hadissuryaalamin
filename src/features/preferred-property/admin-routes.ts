import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorLabel, audit, cleanerUsername, type Outcome } from "../../audit.ts";
import { createCleanerAccount, requireRole } from "../../auth/index.ts";
import { isForeignKeyViolation, isUniqueViolation } from "../../db/errors.ts";
import { PostgresDatabase, type ApplicationDatabase } from "../../db/postgres.ts";
import type { CleanerRow, PropertyRow } from "../../db/types.ts";
import { PreferredPropertyPostgres } from "./postgres.ts";
import type { Rank } from "./ranking/index.ts";
import { broadcast, disconnectUser } from "../../realtime/broadcast.ts";

import { createProperty, propertyNameTaken } from "./properties/index.ts";
import { applyCapDrops, applyReviewBatch, currentPeriod, getReviewsSummary, recomputeAndApply, type ReviewBatchItem } from "./reviews/index.ts";

function isReviewBatchItem(value: unknown): value is ReviewBatchItem {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return Number.isSafeInteger(v.cleaner_id) && Number(v.cleaner_id) > 0 &&
    Number.isInteger(v.stars) && Number(v.stars) >= 1 && Number(v.stars) <= 5;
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
        const row = await new PreferredPropertyPostgres(db).overrideRank(cleanerId, rank);
        if (!row) return reply.code(404).send({ error: "Not found" });
        broadcast({ type: "ranks:changed" });
        await log(request, "set-rank", "ok", `${await cleanerUsername(db, cleanerId)} ${existing.rank} -> ${rank}`);
        return reply.send(row);
      }
      const run = db.transaction((newRank: Rank) => {
        db.prepare("UPDATE cleaners SET rank = ? WHERE user_id = ?").run(newRank, cleanerId);
        applyCapDrops(db, cleanerId, newRank);
      });
      run(rank as Rank);
      broadcast({ type: "ranks:changed" });
      await log(request, "set-rank", "ok", `${await cleanerUsername(db, cleanerId)} ${existing.rank} -> ${rank}`);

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
      const name = await cleanerUsername(db, cleanerId);
      if (db instanceof PostgresDatabase) {
        const deleted = await new PreferredPropertyPostgres(db).deleteCleaner(cleanerId);
        if (!deleted) return reply.code(404).send({ error: "Not found" });
        disconnectUser(cleanerId);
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
      disconnectUser(cleanerId);
      await log(request, "delete-cleaner", "ok", name);

      return reply.code(204).send();
    },
  );

  app.get("/api/reviews/summary", adminOnly, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await getReviewsSummary(db));
  });
}
