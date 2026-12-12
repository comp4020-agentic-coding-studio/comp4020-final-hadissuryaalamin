// Permanent Stocktake events (NFR-04, design §5). Written in the business
// transaction with the same client that changed the row, so a rollback removes
// the event too. The runtime role can only insert and select these rows.

import type { PoolClient } from "pg";
import type { StocktakeActor, StocktakeEventDetail } from "./types.ts";

export type StocktakeEventInput = {
  action: string;
  entityType: string;
  entityId: number;
  detail?: StocktakeEventDetail;
};

function assertActorCanBeStored(actor: StocktakeActor): void {
  const system = actor.via === "system";
  if (system !== (actor.userId === null) || system !== (actor.role === "system")) {
    throw new Error("A Stocktake event must be either a user action or a system action with no user");
  }
}

export async function recordEvent(
  client: PoolClient,
  actor: StocktakeActor,
  input: StocktakeEventInput,
): Promise<number> {
  assertActorCanBeStored(actor);
  if (!Number.isSafeInteger(input.entityId) || input.entityId < 1) {
    throw new Error("A Stocktake event needs a positive entity id");
  }
  if (input.action.trim() === "" || input.entityType.trim() === "") {
    throw new Error("A Stocktake event needs an action and an entity type");
  }
  const result = await client.query<{ id: number }>(
    `INSERT INTO staycrew.stocktake_events (actor_id, via, action, entity_type, entity_id, detail)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      actor.userId,
      actor.via,
      input.action,
      input.entityType,
      input.entityId,
      JSON.stringify(input.detail ?? {}),
    ],
  );
  return result.rows[0].id;
}

const RESERVED_EVENT_DETAIL_KEYS = new Set(["old", "new", "reason"]);

/** The detail convention: what changed, the replacement and why. Extra
 * context can be passed alongside without replacing those three fields. */
export function changeDetail(
  oldValue: unknown,
  newValue: unknown,
  reason?: string,
  extra: Record<string, unknown> = {},
): StocktakeEventDetail {
  const detail: StocktakeEventDetail = { old: oldValue, new: newValue };
  if (reason !== undefined) detail.reason = reason;
  for (const [key, value] of Object.entries(extra)) {
    if (!RESERVED_EVENT_DETAIL_KEYS.has(key)) detail[key] = value;
  }
  return detail;
}
