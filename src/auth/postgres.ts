import type { PostgresDatabase } from "../db/postgres.ts";
import type { UserRow } from "../db/types.ts";
import { hashPassword, verifyPassword } from "./password.ts";

export class PostgresAccounts {
  private readonly db: PostgresDatabase;
  constructor(db: PostgresDatabase) { this.db = db; }

  async findUser(username: string): Promise<UserRow | undefined> {
    return (await this.db.query<UserRow>("SELECT * FROM staycrew.users WHERE username = $1", [username])).rows[0];
  }

  async seedAdmin(username: string | undefined, password: string | undefined) {
    if (!username || !password) return { seeded: false };
    // Serialize bootstrap across function instances without rotating imported accounts.
    return this.db.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(8020, 1)");
      if ((await client.query("SELECT id FROM staycrew.users WHERE role = 'admin' LIMIT 1")).rows[0]) return { seeded: false };
      const hash = await hashPassword(password);
      await client.query("INSERT INTO staycrew.users (username, password_hash, role) VALUES ($1, $2, 'admin')", [username, hash]);
      return { seeded: true, username };
    });
  }

  async authenticate(username: string, password: string) {
    const user = await this.findUser(username);
    if (!user || !await verifyPassword(password, user.password_hash)) return undefined;
    return { user_id: user.id, username: user.username, role: user.role };
  }

  async createCleaner(username: string, password: string) {
    const hash = await hashPassword(password);
    return this.createCleanerHash(username, hash);
  }

  async createCleanerHash(username: string, hash: string) {
    return this.db.transaction(async (client) => {
      const user = (await client.query<{ id: number }>(
        "INSERT INTO staycrew.users (username, password_hash, role) VALUES ($1, $2, 'cleaner') RETURNING id", [username, hash],
      )).rows[0];
      await client.query("INSERT INTO staycrew.cleaners (user_id) VALUES ($1)", [user.id]);
      return { user_id: user.id, username };
    });
  }
}
