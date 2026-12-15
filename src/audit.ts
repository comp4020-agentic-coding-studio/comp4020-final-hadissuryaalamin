// "Who did what" log lines for every change a person makes, whichever way
// they made it (web page, in-app assistant, Slack). One JSON line per event
// on stdout, so `flyctl logs` shows it next to Fastify's request log and it
// outlives any one machine. Never pass a password or a session token in.

import type Database from "better-sqlite3";
import { PostgresDatabase, type ApplicationDatabase } from "./db/postgres.ts";

export type Via = "web" | "assistant" | "slack" | "webhook" | "cron";
export type Outcome = "ok" | "refused";

export interface AuditInput {
  actor: string;
  role: string;
  via: Via;
  action: string;
  outcome: Outcome;
  detail: string;
}

export interface AuditEvent extends AuditInput {
  audit: true;
  time: string;
  msg: string;
}

function writeLine(event: AuditEvent): void {
  process.stdout.write(JSON.stringify(event) + "\n");
}

export function audit(input: AuditInput, sink: (event: AuditEvent) => void = writeLine): void {
  const msg = `${input.actor} (${input.role}) ${input.action} ${input.outcome}: ${input.detail} [${input.via}]`;
  sink({ audit: true, time: new Date().toISOString(), ...input, msg });
}

type ActorLabel = { actor: string; role: string };
type AuditUser = { username: string; role: string };

/** Scheduled work has no signed-in person. Stocktake's purge job writes its
 * one summary line with this label (design §8). */
export const SYSTEM_AUDIT_ACTOR: Readonly<ActorLabel> = Object.freeze({ actor: "system", role: "system" });

export function auditSystem(input: Omit<AuditInput, "actor" | "role">, sink: (event: AuditEvent) => void = writeLine): void {
  audit({ ...SYSTEM_AUDIT_ACTOR, ...input }, sink);
}

function formatActorLabel(row: AuditUser | undefined, userId: number): ActorLabel {
  return row ? { actor: row.username, role: row.role } : { actor: `user#${userId}`, role: "unknown" };
}

export function actorLabel(db: Database.Database, userId: number): ActorLabel;
export function actorLabel(db: PostgresDatabase, userId: number): Promise<ActorLabel>;
export function actorLabel(db: ApplicationDatabase, userId: number): ActorLabel | Promise<ActorLabel>;
export function actorLabel(db: ApplicationDatabase, userId: number): ActorLabel | Promise<ActorLabel> {
  if (db instanceof PostgresDatabase) {
    return db.query<AuditUser>("SELECT username, role FROM staycrew.users WHERE id = $1", [userId])
      .then(({ rows }) => formatActorLabel(rows[0], userId));
  }
  const row = db.prepare("SELECT username, role FROM users WHERE id = ?").get(userId) as AuditUser | undefined;
  return formatActorLabel(row, userId);
}

export async function cleanerUsername(db: ApplicationDatabase, userId: number): Promise<string> {
  const row = await db.prepare("SELECT username FROM users WHERE id = ?").get(userId) as { username: string } | undefined;
  return row ? row.username : `cleaner ${userId}`;
}
