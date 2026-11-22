import { hashPassword } from "./password.ts";
import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { PostgresRepository } from "../db/postgres-repository.ts";

export interface CreateCleanerAccountInput {
  username: string;
  password: string;
}

export interface CreateCleanerAccountResult {
  user_id: number;
  username: string;
}

/**
 * Hashes the password and inserts a `users` row (role `cleaner`) plus its
 * matching `cleaners` row (default `rank` of `normal`), in one transaction.
 * Plain function, not an HTTP route — task 004's admin "create cleaner"
 * endpoint calls this. Throws (unique constraint) if the username is taken.
 */
export async function createCleanerAccount(
  db: ApplicationDatabase,
  input: CreateCleanerAccountInput,
): Promise<CreateCleanerAccountResult> {
  const passwordHash = await hashPassword(input.password);
  return createCleanerAccountFromHash(db, input.username, passwordHash);
}

/** Internal confirmation path: plaintext passwords never enter proposal storage. */
export async function createCleanerAccountFromHash(db: ApplicationDatabase, username: string, passwordHash: string): Promise<CreateCleanerAccountResult> {
  if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(passwordHash)) throw new Error("Invalid password hash");
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).createCleanerHash(username, passwordHash);

  const insert = db.transaction((username: string, hash: string): number => {
    const result = db
      .prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'cleaner')")
      .run(username, hash);
    const userId = Number(result.lastInsertRowid);
    db.prepare("INSERT INTO cleaners (user_id) VALUES (?)").run(userId);
    return userId;
  });

  const userId = insert(username, passwordHash);
  return { user_id: userId, username };
}
