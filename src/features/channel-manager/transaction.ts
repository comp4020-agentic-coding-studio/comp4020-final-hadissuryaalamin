// The one Channel Manager transaction lock (system-design.md §6.1). Every
// mutation and booking sync runs inside this helper. Nested calls reuse the same
// PostgreSQL transaction through PostgresDatabase.transaction(), so the lock is
// held for the whole operation. Channex HTTP calls happen outside it.

import type { PoolClient } from "pg";
import { PostgresDatabase, type ApplicationDatabase } from "../../db/postgres.ts";
import { ChannelManagerError } from "./errors.ts";

/** `pg_advisory_xact_lock(8020, 3)`: account setup owns (8020, 1), Stocktake
 * owns (8020, 2) and the SQLite import owns (8020, 4020). */
export const CHANNEL_MANAGER_LOCK_KEY = [8020, 3] as const;

export async function withChannelManagerTransaction<T>(
  db: PostgresDatabase,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return db.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [...CHANNEL_MANAGER_LOCK_KEY]);
    return work(client);
  });
}

/** Refuses a non-PostgreSQL adapter with the contract's 503. Authentication
 * and role checks must happen before this call. */
export function requireChannelManagerDatabase(db: ApplicationDatabase): PostgresDatabase {
  if (!(db instanceof PostgresDatabase)) throw new ChannelManagerError("channel_manager_unavailable");
  return db;
}
