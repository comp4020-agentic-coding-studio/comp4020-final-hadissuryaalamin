// Stocktake account operations (task T09). Admins create and list only the two
// new roles; the existing password hashing is reused and no Cleaner row is
// written. Passwords and hashes never enter a response, event or log line.

import { actorLabel, audit } from "../../audit.ts";
import { hashPassword } from "../../auth/password.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { StocktakeError } from "./errors.ts";
import { changeDetail, recordEvent } from "./events.ts";
import { withStocktakeTransaction } from "./transaction.ts";
import {
  authorizeActor,
  type AccountInput,
  type AccountsResponse,
  type StocktakeActor,
} from "./types.ts";

type Account = AccountsResponse["accounts"][number];

async function writeAudit(
  db: PostgresDatabase,
  actor: StocktakeActor,
  action: string,
  detail: string,
): Promise<void> {
  if (actor.userId === null) return;
  const label = await actorLabel(db, actor.userId);
  audit({
    ...label,
    via: actor.via === "slack" ? "slack" : "web",
    action,
    outcome: "ok",
    detail,
  });
}

export async function listAccounts(db: PostgresDatabase, actor: StocktakeActor): Promise<AccountsResponse> {
  authorizeActor(actor, ["admin"]);
  const rows = (await db.query<{ user_id: number; username: string; role: Account["role"] }>(
    `SELECT id AS user_id, username, role
     FROM staycrew.users
     WHERE role IN ('storekeeper', 'purchasing')
     ORDER BY username, id`,
  )).rows;
  return {
    accounts: rows.map((row) => ({
      user_id: Number(row.user_id),
      username: row.username,
      role: row.role,
    })),
  };
}

export async function createAccount(
  db: PostgresDatabase,
  input: AccountInput,
  actor: StocktakeActor,
): Promise<Account> {
  authorizeActor(actor, ["admin"]);
  if (input.role !== "storekeeper" && input.role !== "purchasing") {
    throw new StocktakeError("invalid_input", {
      fields: [{ field: "role", message: "Role must be storekeeper or purchasing." }],
    });
  }
  const username = input.username.trim();
  // Hash the submitted password exactly; the T06 schema keeps its characters.
  const passwordHash = await hashPassword(input.password);

  const account = await withStocktakeTransaction(db, async (client) => {
    const existing = (await client.query("SELECT id FROM staycrew.users WHERE username = $1", [username])).rows[0];
    if (existing) throw new StocktakeError("name_taken");
    // Another feature, such as Cleaner creation, can insert the same globally
    // unique username between the lookup and this INSERT. Let the unique
    // constraint decide at that boundary instead of leaking SQLSTATE 23505.
    const row = (await client.query<{ id: number; username: string; role: Account["role"] }>(
      `INSERT INTO staycrew.users (username, password_hash, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (username) DO NOTHING
       RETURNING id, username, role`,
      [username, passwordHash, input.role],
    )).rows[0];
    if (!row) throw new StocktakeError("name_taken");
    const saved: Account = { user_id: Number(row.id), username: row.username, role: row.role };
    await recordEvent(client, actor, {
      action: "create-account",
      entityType: "account",
      entityId: saved.user_id,
      detail: changeDetail(null, { username: saved.username, role: saved.role }),
    });
    return saved;
  });
  await writeAudit(db, actor, "create-account", `${account.username} (${account.role})`);
  return account;
}
