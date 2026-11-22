// Connection/schema module for tasks 002-006: import `db` for the live
// singleton (path resolved from DB_PATH/DATA_DIR, see connection.ts), or call
// `createConnection` directly to open an isolated DB (tests, scripts) — e.g.
// `createConnection(":memory:")` for a throwaway in-memory DB.
export { createConnection, resolveDbPath } from "./connection.ts";
export { migrate } from "./schema.ts";
export type { CleanerRow, PickRow, PropertyRow, Rank, ReviewRow, Role, UserRow } from "./types.ts";

import { createConnection, resolveDbPath } from "./connection.ts";
import { PostgresDatabase, type ApplicationDatabase } from "./postgres.ts";

/** PostgreSQL runtime pools use pre-applied migrations. SQLite remains available
 * for local/v1 comparison; never point a serverless deploy at its local file. */
export const db: ApplicationDatabase = process.env.DATABASE_URL
  ? new PostgresDatabase(process.env.DATABASE_URL)
  : createConnection(resolveDbPath());
