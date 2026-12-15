// Frontdesk account operations (FR-01). Admins list and create only the
// frontdesk role. Passwords and hashes never enter a response, event or log.

import { hashPassword } from "../../auth/password.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { ChannelManagerError } from "./errors.ts";
import { parseInput, accountInputSchema, authorizeChannelManagerActor, type AccountInput, type ChannelManagerActor } from "./types.ts";
import { recordCmEvent, writeCmAudit } from "./events.ts";
import { withChannelManagerTransaction } from "./transaction.ts";

export type FrontdeskAccount = { user_id: number; username: string; role: "frontdesk" };

export type FrontdeskAccountsResponse = { accounts: FrontdeskAccount[] };

export async function listFrontdeskAccounts(db: PostgresDatabase, actor: ChannelManagerActor): Promise<FrontdeskAccountsResponse> {
  authorizeChannelManagerActor(actor, ["admin"]);
  const rows = (await db.query<{ user_id: number; username: string; role: string }>(
    `SELECT id AS user_id, username, role
     FROM staycrew.users
     WHERE role = 'frontdesk'
     ORDER BY username`,
  )).rows;
  return {
    accounts: rows.map((row) => ({ user_id: Number(row.user_id), username: row.username, role: "frontdesk" })),
  };
}

export async function createFrontdeskAccount(
  db: PostgresDatabase,
  input: AccountInput,
  actor: ChannelManagerActor,
): Promise<FrontdeskAccount> {
  authorizeChannelManagerActor(actor, ["admin"]);
  const parsed = parseInput(accountInputSchema, input);
  const username = parsed.username.trim();
  // Hash the submitted password exactly; the schema keeps its characters.
  const passwordHash = await hashPassword(parsed.password);

  const account = await withChannelManagerTransaction(db, async (client) => {
    const existing = (await client.query("SELECT id FROM staycrew.users WHERE username = $1", [username])).rows[0];
    if (existing) throw new ChannelManagerError("name_taken");
    // Another feature can insert the same globally unique username between
    // the lookup and this INSERT. Let the unique constraint decide.
    const row = (await client.query<{ id: number; username: string; role: string }>(
      `INSERT INTO staycrew.users (username, password_hash, role)
       VALUES ($1, $2, 'frontdesk')
       ON CONFLICT (username) DO NOTHING
       RETURNING id, username, role`,
      [username, passwordHash],
    )).rows[0];
    if (!row) throw new ChannelManagerError("name_taken");
    const saved: FrontdeskAccount = { user_id: Number(row.id), username: row.username, role: "frontdesk" };
    await recordCmEvent(client, actor, {
      action: "create-account",
      entityType: "account",
      entityId: saved.user_id,
      detail: { username: saved.username, role: saved.role },
    });
    return saved;
  });
  await writeCmAudit(db, actor, "create-account", `${account.username} (${account.role})`);
  return account;
}
