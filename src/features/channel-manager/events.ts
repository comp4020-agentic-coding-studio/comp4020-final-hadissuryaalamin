// Permanent Channel Manager events (FR-22, system-design.md §5). Written in the
// business transaction with the same client that changed the row, so a rollback
// removes the event too. The runtime role can only insert and select these rows.
// Audit lines go to stdout and never carry a secret.

import type { PoolClient } from "pg";
import { actorLabel, audit, auditSystem } from "../../audit.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import type { ChannelManagerActor, EventDetail } from "./types.ts";

export type ChannelManagerEventInput = {
  action: string;
  entityType: string;
  entityId: number | string;
  propertyId?: number | null;
  detail?: EventDetail;
};

const SECRET_KEY = /(secret|token|password|api[-_]?key|authorization|signature)/i;

/** Removes anything that looks like a credential before it is stored or
 * logged. Nested objects and arrays are cleaned too. */
export function redactDetail(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactDetail);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        SECRET_KEY.test(key) ? "[redacted]" : redactDetail(entry),
      ]),
    );
  }
  return value;
}

function assertActorCanBeStored(actor: ChannelManagerActor): void {
  const system = actor.userId === null;
  const systemVia = actor.via === "webhook" || actor.via === "cron" || actor.via === "system";
  if (system !== systemVia || system !== (actor.role === "system")) {
    throw new Error("A Channel Manager event must be either a user action or a system action with no user");
  }
}

export async function recordCmEvent(
  client: PoolClient,
  actor: ChannelManagerActor,
  input: ChannelManagerEventInput,
): Promise<number> {
  assertActorCanBeStored(actor);
  const entityId = String(input.entityId);
  if (input.action.trim() === "" || input.entityType.trim() === "" || entityId.trim() === "") {
    throw new Error("A Channel Manager event needs an action, an entity type and an entity id");
  }
  const result = await client.query<{ id: number }>(
    `INSERT INTO staycrew.cm_events (actor_id, via, action, property_id, entity_type, entity_id, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      actor.userId,
      actor.via,
      input.action,
      input.propertyId ?? null,
      input.entityType,
      entityId,
      JSON.stringify(redactDetail(input.detail ?? {})),
    ],
  );
  return Number(result.rows[0].id);
}

/** One structured "who did what" line, written after the transaction commits. */
export async function writeCmAudit(
  db: PostgresDatabase,
  actor: ChannelManagerActor,
  action: string,
  detail: string,
): Promise<void> {
  if (actor.userId === null) {
    auditSystem({ via: actor.via === "cron" ? "cron" : "webhook", action, outcome: "ok", detail });
    return;
  }
  const label = await actorLabel(db, actor.userId);
  audit({ ...label, via: actor.via, action, outcome: "ok", detail });
}
