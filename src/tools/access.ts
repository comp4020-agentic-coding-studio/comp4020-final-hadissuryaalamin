import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { PostgresRepository } from "../db/postgres-repository.ts";

// Always async so callers need not care which backend is behind the database.

export async function hasToolAccess(db: ApplicationDatabase, userId: number, slug: string): Promise<boolean> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).hasToolAccess(userId, slug);
  return db.prepare("SELECT 1 FROM tool_access WHERE user_id = ? AND tool_slug = ?").get(userId, slug) !== undefined;
}

/** Idempotent: a repeat grant updates the tool role rather than adding a row. */
export async function grantTool(db: ApplicationDatabase, userId: number, slug: string, toolRole: string): Promise<void> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).grantTool(userId, slug, toolRole);
  db.prepare(
    `INSERT INTO tool_access (user_id, tool_slug, tool_role) VALUES (?, ?, ?)
     ON CONFLICT (user_id, tool_slug) DO UPDATE SET tool_role = excluded.tool_role`,
  ).run(userId, slug, toolRole);
}

/** Revoking a grant that was never made is a no-op. */
export async function revokeTool(db: ApplicationDatabase, userId: number, slug: string): Promise<void> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).revokeTool(userId, slug);
  db.prepare("DELETE FROM tool_access WHERE user_id = ? AND tool_slug = ?").run(userId, slug);
}

export async function grantsFor(db: ApplicationDatabase, userId: number): Promise<string[]> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).grantsFor(userId);
  const rows = db.prepare("SELECT tool_slug FROM tool_access WHERE user_id = ? ORDER BY tool_slug").all(userId) as { tool_slug: string }[];
  return rows.map((row) => row.tool_slug);
}
