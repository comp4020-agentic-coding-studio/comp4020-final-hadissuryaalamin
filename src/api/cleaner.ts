// Cleaner-facing & shared read API routes: epic.md "API surface" (cleaner +
// "anyone logged in" sections) and task 005. Routing + transaction wiring
// only — auth comes from task 002 (requireAuth), scoring/ranking math from
// task 003 (ranking/*). No Fastify server instance exists yet (task 006);
// this module exports a plugin function for that task to `app.register(...)`
// (same shape as task 004's src/api/admin.ts: `(app, { db }) => Promise<void>`).

import type Database from "better-sqlite3";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireAuth } from "../auth/index.ts";
import { activePeriod, capForRank, computeScore, type PeriodedReview, type Rank } from "../ranking/index.ts";
import type { CleanerRow, CleanerStatus, PickRow, PropertyRow } from "../db/types.ts";
import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { PostgresRepository } from "../db/postgres-repository.ts";
import { broadcast } from "../realtime/broadcast.ts";
import { actorLabel, audit } from "../audit.ts";

export function propertyLabel(db: Database.Database, propertyId: number): string;
export function propertyLabel(db: PostgresDatabase, propertyId: number): Promise<string>;
export function propertyLabel(db: ApplicationDatabase, propertyId: number): string | Promise<string>;
export function propertyLabel(db: ApplicationDatabase, propertyId: number): string | Promise<string> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).propertyLabel(propertyId);
  const row = db.prepare("SELECT name FROM properties WHERE id = ?").get(propertyId) as { name: string } | undefined;
  return row ? `property ${propertyId} "${row.name}"` : `property ${propertyId}`;
}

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
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).getMyStatus(userId);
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
type Leaderboard = Awaited<ReturnType<PostgresRepository["getLeaderboard"]>>;
export function getLeaderboard(db: Database.Database): Leaderboard;
export function getLeaderboard(db: PostgresDatabase): Promise<Leaderboard>;
export function getLeaderboard(db: ApplicationDatabase): Leaderboard | Promise<Leaderboard>;
export function getLeaderboard(db: ApplicationDatabase): Leaderboard | Promise<Leaderboard> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).getLeaderboard();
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

/** Body of `GET /api/properties`: every property with its current claimant, if any. */
type Properties = Awaited<ReturnType<PostgresRepository["getProperties"]>>;
export function getPropertiesList(db: Database.Database): Properties;
export function getPropertiesList(db: PostgresDatabase): Promise<Properties>;
export function getPropertiesList(db: ApplicationDatabase): Properties | Promise<Properties>;
export function getPropertiesList(db: ApplicationDatabase): Properties | Promise<Properties> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).getProperties();
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.address, u.username AS owner_username
       FROM properties p
       LEFT JOIN picks pk ON pk.property_id = p.id
       LEFT JOIN users u ON u.id = pk.cleaner_id
       ORDER BY p.id`,
    )
    .all() as { id: number; name: string; address: string; owner_username: string | null }[];

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    address: r.address,
    owner: r.owner_username ?? null,
  }));
}

/** Why `claimProperty` refused -- covers every early-return the old inline handler had. */
export type ClaimFailureReason = "forbidden" | "property-not-found" | "no-free-slot" | "already-claimed";

/** Discriminated result of attempting to claim a property for a cleaner. */
export type ClaimResult = { ok: true; pick: PickRow } | { ok: false; reason: ClaimFailureReason };

/**
 * Claims `propertyId` for `userId`, or returns why it couldn't. Broadcasts
 * `pick:claimed` on success, same as the route always has. Does not check
 * `role` -- callers (the HTTP route, or an assistant propose tool) are
 * responsible for that; `"forbidden"` here only covers "no cleaners row".
 */
export function claimProperty(db: Database.Database, userId: number, propertyId: number): ClaimResult;
export function claimProperty(db: PostgresDatabase, userId: number, propertyId: number): Promise<ClaimResult>;
export function claimProperty(db: ApplicationDatabase, userId: number, propertyId: number): ClaimResult | Promise<ClaimResult>;
export function claimProperty(db: ApplicationDatabase, userId: number, propertyId: number): ClaimResult | Promise<ClaimResult> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).claimProperty(userId, propertyId).then((result) => {
    if (result.ok) db.afterCommit(() => broadcast({ type: "pick:claimed", payload: { property_id: propertyId } }));
    return result;
  });
  const cleaner = db.prepare("SELECT * FROM cleaners WHERE user_id = ?").get(userId) as
    | CleanerRow
    | undefined;
  if (!cleaner) {
    return { ok: false, reason: "forbidden" };
  }

  const property = db.prepare("SELECT * FROM properties WHERE id = ?").get(propertyId) as
    | PropertyRow
    | undefined;
  if (!property) {
    return { ok: false, reason: "property-not-found" };
  }

  const cap = capForRank(cleaner.rank);
  const existingPicks = db
    .prepare("SELECT slot FROM picks WHERE cleaner_id = ?")
    .all(userId) as { slot: number }[];
  if (existingPicks.length >= cap) {
    return { ok: false, reason: "no-free-slot" };
  }

  const usedSlots = new Set(existingPicks.map((p) => p.slot));
  let nextSlot = 1;
  while (usedSlots.has(nextSlot)) nextSlot++;

  // Rely on the DB's unique constraint on picks.property_id to reject a
  // racing double-claim (409) rather than pre-checking then inserting.
  try {
    const insert = db.transaction((slot: number) => {
      db.prepare("INSERT INTO picks (cleaner_id, property_id, slot) VALUES (?, ?, ?)").run(
        userId,
        propertyId,
        slot,
      );
    });
    insert(nextSlot);
  } catch {
    return { ok: false, reason: "already-claimed" };
  }

  const row = db
    .prepare("SELECT * FROM picks WHERE cleaner_id = ? AND property_id = ?")
    .get(userId, propertyId) as PickRow;
  broadcast({ type: "pick:claimed", payload: { property_id: propertyId } });
  return { ok: true, pick: row };
}

/** Why `releaseProperty` refused. */
export type ReleaseFailureReason = "not-found" | "forbidden";

/** Discriminated result of attempting to release a pick for a cleaner. */
export type ReleaseResult = { ok: true; pick: PickRow } | { ok: false; reason: ReleaseFailureReason };

/** Releases `pickId` on behalf of `userId`, or returns why it couldn't. Broadcasts `pick:released` on success. */
export function releaseProperty(db: Database.Database, userId: number, pickId: number): ReleaseResult;
export function releaseProperty(db: PostgresDatabase, userId: number, pickId: number): Promise<ReleaseResult>;
export function releaseProperty(db: ApplicationDatabase, userId: number, pickId: number): ReleaseResult | Promise<ReleaseResult>;
export function releaseProperty(db: ApplicationDatabase, userId: number, pickId: number): ReleaseResult | Promise<ReleaseResult> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).releaseProperty(userId, pickId).then((result) => {
    if (result.ok) db.afterCommit(() => broadcast({ type: "pick:released", payload: { property_id: result.pick.property_id } }));
    return result;
  });
  const pick = db.prepare("SELECT * FROM picks WHERE id = ?").get(pickId) as PickRow | undefined;
  if (!pick) {
    return { ok: false, reason: "not-found" };
  }
  if (pick.cleaner_id !== userId) {
    return { ok: false, reason: "forbidden" };
  }
  db.prepare("DELETE FROM picks WHERE id = ?").run(pickId);
  broadcast({ type: "pick:released", payload: { property_id: pick.property_id } });
  return { ok: true, pick };
}

export default async function cleanerRoutes(app: FastifyInstance, opts: { db: ApplicationDatabase }): Promise<void> {
  const { db } = opts;
  const authed = { preHandler: requireAuth };

  app.get("/api/me", authed, async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = request.session!.user_id;
    const status = await getMyStatus(db, userId);
    if (!status) {
      return reply.code(404).send({ error: "Not a cleaner" });
    }
    return reply.send(status);
  });

  app.post(
    "/api/picks",
    authed,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const userId = request.session!.user_id;
      const who = await actorLabel(db, userId);
      if (request.session!.role !== "cleaner") {
        audit({ ...who, via: "web", action: "claim", outcome: "refused", detail: "only cleaners can claim" });
        return reply.code(403).send({ error: "Forbidden" });
      }
      const propertyId = (request.body as { property_id?: number } | undefined)?.property_id;
      if (typeof propertyId !== "number" || !Number.isSafeInteger(propertyId) || propertyId < 1) {
        return reply.code(400).send({ error: "property_id is required" });
      }

      const result = await claimProperty(db, userId, propertyId);
      const label = await propertyLabel(db, propertyId);
      audit({
        ...who,
        via: "web",
        action: "claim",
        outcome: result.ok ? "ok" : "refused",
        detail: result.ok ? `${label} into slot ${result.pick.slot}` : `${label} (${result.reason})`,
      });
      if (!result.ok) {
        const status: Record<ClaimFailureReason, number> = {
          forbidden: 403,
          "property-not-found": 404,
          "no-free-slot": 400,
          "already-claimed": 409,
        };
        const message: Record<ClaimFailureReason, string> = {
          forbidden: "Forbidden",
          "property-not-found": "Property not found",
          "no-free-slot": "No free slot",
          "already-claimed": "Property already claimed",
        };
        return reply.code(status[result.reason]).send({ error: message[result.reason] });
      }
      return reply.code(201).send(result.pick);
    },
  );

  app.delete(
    "/api/picks/:id",
    authed,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const userId = request.session!.user_id;
      const id = Number((request.params as { id: string }).id);
      const before = await db.prepare("SELECT property_id FROM picks WHERE id = ?").get(id) as { property_id: number } | undefined;
      const result = await releaseProperty(db, userId, id);
      audit({
        ...await actorLabel(db, userId),
        via: "web",
        action: "release",
        outcome: result.ok ? "ok" : "refused",
        detail: `${before ? await propertyLabel(db, before.property_id) : `pick ${id}`}${result.ok ? "" : ` (${result.reason})`}`,
      });
      if (!result.ok) {
        const status: Record<ReleaseFailureReason, number> = { "not-found": 404, forbidden: 403 };
        const message: Record<ReleaseFailureReason, string> = { "not-found": "Not found", forbidden: "Forbidden" };
        return reply.code(status[result.reason]).send({ error: message[result.reason] });
      }
      return reply.code(204).send();
    },
  );

  app.get("/api/leaderboard", authed, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await getLeaderboard(db));
  });

  app.get("/api/properties", authed, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await getPropertiesList(db));
  });
}
