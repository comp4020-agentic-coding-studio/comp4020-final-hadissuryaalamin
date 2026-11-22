// One durable, versioned proposal per user. The model sees only its description.
import { randomUUID } from "node:crypto";
import type Sqlite from "better-sqlite3";
import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { seal, unseal } from "../state/crypto.ts";

const TTL_MS = 5 * 60 * 1000;
export interface Proposal { id: string; type: string; data: unknown; description: string }
interface Row { id: string; type: string; payload: string; description: string }
function proposal(row: Row | undefined, userId: number): Proposal | undefined {
  if (!row) return undefined;
  return { id: row.id, type: row.type, data: unseal(row.payload, `proposal:${userId}:${row.id}`), description: row.description };
}

export function setProposal(db: Sqlite.Database, userId: number, type: string, data: unknown, description: string): void;
export function setProposal(db: PostgresDatabase, userId: number, type: string, data: unknown, description: string): Promise<void>;
export function setProposal(db: ApplicationDatabase, userId: number, type: string, data: unknown, description: string): void | Promise<void>;
export function setProposal(db: ApplicationDatabase, userId: number, type: string, data: unknown, description: string): void | Promise<void> {
  const id = randomUUID();
  const payload = seal(data, `proposal:${userId}:${id}`);
  if (db instanceof PostgresDatabase) return db.query(`INSERT INTO staycrew.pending_proposals
    (user_id,id,type,payload,description,expires_at) VALUES ($1,$2,$3,$4,$5,clock_timestamp()+interval '5 minutes')
    ON CONFLICT (user_id) DO UPDATE SET id=excluded.id,type=excluded.type,payload=excluded.payload,
      description=excluded.description,expires_at=excluded.expires_at`, [userId,id,type,payload,description]).then(() => {});
  db.prepare(`INSERT INTO pending_proposals (user_id,id,type,payload,description,expires_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT (user_id) DO UPDATE SET id=excluded.id,type=excluded.type,payload=excluded.payload,
      description=excluded.description,expires_at=excluded.expires_at`).run(userId,id,type,payload,description,Date.now()+TTL_MS);
}

export function getProposal(db: Sqlite.Database, userId: number): Proposal | undefined;
export function getProposal(db: PostgresDatabase, userId: number): Promise<Proposal | undefined>;
export function getProposal(db: ApplicationDatabase, userId: number): Proposal | undefined | Promise<Proposal | undefined>;
export function getProposal(db: ApplicationDatabase, userId: number): Proposal | undefined | Promise<Proposal | undefined> {
  if (db instanceof PostgresDatabase) return (async () => {
    await db.query("DELETE FROM staycrew.pending_proposals WHERE user_id=$1 AND expires_at<=clock_timestamp()", [userId]);
    return proposal((await db.query<Row>("SELECT * FROM staycrew.pending_proposals WHERE user_id=$1 AND expires_at>clock_timestamp()", [userId])).rows[0],userId);
  })();
  db.prepare("DELETE FROM pending_proposals WHERE user_id=? AND expires_at<=?").run(userId,Date.now());
  return proposal(db.prepare("SELECT * FROM pending_proposals WHERE user_id=?").get(userId) as Row | undefined,userId);
}

export async function clearProposal(db: ApplicationDatabase, userId: number, expectedId?: string | null): Promise<boolean> {
  if (expectedId === null) return false;
  if (db instanceof PostgresDatabase) return (await db.query(`DELETE FROM staycrew.pending_proposals
    WHERE user_id=$1 AND ($2::uuid IS NULL OR id=$2)`, [userId,expectedId ?? null])).rowCount !== 0;
  return db.prepare("DELETE FROM pending_proposals WHERE user_id=? AND (? IS NULL OR id=?)").run(userId,expectedId ?? null,expectedId ?? null).changes > 0;
}

/** In PostgreSQL, deletion and business writes commit/roll back together. */
export async function withProposal<T>(db: ApplicationDatabase, userId: number, expectedId: string | null | undefined,
  work: (value: Proposal) => Promise<T>): Promise<T | undefined> {
  if (expectedId === null) return undefined;
  if (db instanceof PostgresDatabase) return db.transaction(async (client) => {
    const row = (await client.query<Row>(`SELECT * FROM staycrew.pending_proposals WHERE user_id=$1
      AND ($2::uuid IS NULL OR id=$2) AND expires_at>clock_timestamp() FOR UPDATE`, [userId,expectedId ?? null])).rows[0];
    const value = proposal(row,userId);
    if (!value) return undefined;
    await client.query("DELETE FROM staycrew.pending_proposals WHERE user_id=$1 AND id=$2", [userId,value.id]);
    return work(value);
  });
  const row = db.prepare(`DELETE FROM pending_proposals WHERE user_id=? AND (? IS NULL OR id=?)
    AND expires_at>? RETURNING *`).get(userId,expectedId ?? null,expectedId ?? null,Date.now()) as Row | undefined;
  const value = proposal(row,userId);
  return value ? work(value) : undefined;
}
