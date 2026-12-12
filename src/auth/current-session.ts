import type { ApplicationDatabase } from "../db/postgres.ts";
import type { Role } from "../db/types.ts";
import type { SessionPayload } from "./session.ts";
import { isSessionRole } from "./session.ts";

/** The trusted identity every guard and Stocktake operation works from. */
export interface CurrentSession {
  user_id: number;
  username: string;
  role: Role;
}

/**
 * Reads the signed token's user from the database. A deleted user or an
 * unknown current role resolves to null, so the cookie's role never grants
 * access on its own.
 */
export async function resolveCurrentSession(
  db: ApplicationDatabase,
  payload: SessionPayload | null | undefined,
): Promise<CurrentSession | null> {
  if (!payload) return null;
  const row = (await db.prepare("SELECT id, username, role FROM users WHERE id = ?").get(payload.user_id)) as
    | { id: unknown; username: unknown; role: unknown }
    | undefined;
  if (!row) return null;
  if (typeof row.id !== "number" || typeof row.username !== "string" || !isSessionRole(row.role)) return null;
  return { user_id: row.id, username: row.username, role: row.role };
}
