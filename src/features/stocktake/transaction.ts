// The one Stocktake transaction lock (contracts.md §6.2). Every mutation that
// can affect a count, a request or the order calculation runs inside this
// helper. Nested calls reuse the same PostgreSQL transaction through
// PostgresDatabase.transaction(), so the lock is held for the whole operation.

import type { PoolClient } from "pg";
import { PostgresDatabase, type ApplicationDatabase } from "../../db/postgres.ts";
import { StocktakeError } from "./errors.ts";

/** `pg_advisory_xact_lock(8020, 2)`: account setup already owns (8020, 1) and
 * the SQLite import owns (8020, 4020). No task adds a second key. */
export const STOCKTAKE_LOCK_KEY = [8020, 2] as const;

export async function withStocktakeTransaction<T>(
  db: PostgresDatabase,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return db.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [...STOCKTAKE_LOCK_KEY]);
    return work(client);
  });
}

/** Refuses a non-PostgreSQL adapter with the contract's 503. Authentication
 * and role checks must happen before this call. */
export function requireStocktakeDatabase(db: ApplicationDatabase): PostgresDatabase {
  if (!(db instanceof PostgresDatabase)) throw new StocktakeError("stocktake_unavailable");
  return db;
}
