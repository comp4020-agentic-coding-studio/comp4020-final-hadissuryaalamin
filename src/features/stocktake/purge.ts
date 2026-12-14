// Bounded image clean-up (task T14, design §8). An hourly signed scheduler
// run marks eligible rows deleted under the one Stocktake advisory lock,
// removes the objects outside it, then marks successful rows purged. Failures
// stay deleted-but-unpurged and are retried next run; an object that is
// already gone counts as deleted. One system audit summary is written per run.

import type { AuditEvent } from "../../audit.ts";
import { auditSystem } from "../../audit.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { StocktakeError } from "./errors.ts";
import type { StocktakeImageStorage } from "./types.ts";
import { withStocktakeTransaction } from "./transaction.ts";

/** Each run deletes at most 100 objects (contracts.md §3.4). */
export const PURGE_BATCH_LIMIT = 100;
/** An image never attached within 24 hours is cleaned up (design §8). */
export const UNATTACHED_PHOTO_LIFETIME_HOURS = 24;

export type PurgeResult = { deleted: number; failed: number; remaining: number };

export type PurgeOptions = {
  /** Test seam for the one summary line; production uses stdout. */
  auditSink?: (event: AuditEvent) => void;
};

/** Expired count photos, unattached uploads older than 24 hours and explicitly
 * removed images. Attached order evidence and current item photos are kept. */
export function purgeCandidateCondition(alias = "img"): string {
  return `${alias}.purged_at IS NULL AND (
    ${alias}.deleted_at IS NOT NULL
    OR (${alias}.attached_at IS NULL
        AND ${alias}.created_at <= clock_timestamp() - interval '${UNATTACHED_PHOTO_LIFETIME_HOURS} hours')
    OR (${alias}.kind = 'count_area'
        AND ${alias}.attached_at IS NOT NULL
        AND ${alias}.created_at <= clock_timestamp() - interval '90 days')
  )`;
}

export function purgeAuditDetail(deleted: number, failed: number, remaining: number): string {
  return `deleted ${deleted}, failed ${failed}, remaining ${remaining}`;
}

type CandidateRow = { id: number; object_key: string };

export async function purgeImages(
  db: PostgresDatabase,
  storage: StocktakeImageStorage | undefined,
  options: PurgeOptions = {},
): Promise<PurgeResult> {
  if (!storage) throw new StocktakeError("image_storage_unavailable");

  // Phase 1: select the bounded batch and revoke every selected row under the
  // shared lock, so it can never be attached while its object is being removed.
  const candidates = await withStocktakeTransaction(db, async (client) => {
    const rows = (await client.query<CandidateRow>(
      `SELECT img.id, img.object_key
       FROM staycrew.stocktake_images img
       WHERE ${purgeCandidateCondition("img")}
       ORDER BY img.id
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [PURGE_BATCH_LIMIT],
    )).rows;
    if (rows.length > 0) {
      await client.query(
        `UPDATE staycrew.stocktake_images
         SET deleted_at = COALESCE(deleted_at, clock_timestamp())
         WHERE id = ANY($1::bigint[])`,
        [rows.map((row) => row.id)],
      );
    }
    return rows;
  });

  // Phase 2: remove objects outside the lock. A failed delete is retried on
  // the next run; an already missing object is success.
  const purged: number[] = [];
  let failed = 0;
  for (const candidate of candidates) {
    try {
      await storage.delete(candidate.object_key);
      purged.push(candidate.id);
    } catch {
      failed++;
    }
  }

  // Phase 3: mark the successful rows purged under the lock.
  if (purged.length > 0) {
    await withStocktakeTransaction(db, async (client) => {
      await client.query(
        `UPDATE staycrew.stocktake_images
         SET purged_at = clock_timestamp()
         WHERE id = ANY($1::bigint[]) AND purged_at IS NULL`,
        [purged],
      );
    });
  }

  const remaining = Number((await db.query(
    `SELECT count(*) AS count
     FROM staycrew.stocktake_images img
     WHERE ${purgeCandidateCondition("img")}`,
  )).rows[0].count);

  const result = { deleted: purged.length, failed, remaining };
  auditSystem({
    via: "web",
    action: "purge-stocktake-images",
    outcome: "ok",
    detail: purgeAuditDetail(result.deleted, result.failed, result.remaining),
  }, options.auditSink);
  return result;
}
