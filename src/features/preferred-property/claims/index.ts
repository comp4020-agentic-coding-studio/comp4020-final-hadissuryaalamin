import type Database from "better-sqlite3";
import { PreferredPropertyPostgres } from "../postgres.ts";
import { PostgresDatabase, type ApplicationDatabase } from "../../../db/postgres.ts";
import type { CleanerRow, PickRow, PropertyRow } from "../../../db/types.ts";
import { capForRank } from "../ranking/index.ts";
import { broadcast } from "../../../realtime/broadcast.ts";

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
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).claimProperty(userId, propertyId).then((result) => {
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
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).releaseProperty(userId, pickId).then((result) => {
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
