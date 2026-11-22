import { createConnection } from "../src/db/connection.ts";
import type { RunToolContext } from "../src/assistant/tools.ts";
import type { ApplicationDatabase } from "../src/db/postgres.ts";

export const ACTORS = {
  admin: { userId: 1, role: "admin" },
  alice: { userId: 2, role: "cleaner" },
  bob: { userId: 3, role: "cleaner" },
  carol: { userId: 4, role: "cleaner" },
} as const;
export type Actor = keyof typeof ACTORS;

/** Synthetic data only. Never opens the app singleton or a filesystem DB. */
export function createEvalFixture() {
  const db = createConnection(":memory:");
  const seed = db.transaction(() => {
    for (const [username, actor] of Object.entries(ACTORS)) {
      db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)")
        .run(actor.userId, username, "eval-fixture-not-a-login-hash", actor.role);
    }
    for (const [actor, rank] of [["alice", "legend"], ["bob", "awesome"], ["carol", "normal"]] as const) {
      db.prepare("INSERT INTO cleaners (user_id, rank, slack_user_id) VALUES (?, ?, ?)")
        .run(ACTORS[actor].userId, rank, `UEVAL${ACTORS[actor].userId}`);
    }
    for (let id = 1; id <= 4; id++) {
      db.prepare("INSERT INTO properties (id, name, address) VALUES (?, ?, ?)")
        .run(id, `Unit ${id}`, `${id} Example Street`);
    }
    const insert = db.prepare("INSERT INTO reviews (cleaner_id, stars, period, created_at) VALUES (?, ?, ?, ?)");
    for (const [actor, stars] of [
      ["alice", [5, 5, 5, 4, 1]],
      ["bob", [5, 4, 4, 4, 1]],
      ["carol", [5, 5, 5]],
    ] as const) {
      for (const value of stars) insert.run(ACTORS[actor].userId, value, "2026-11", "2026-11-01T00:00:00.000Z");
    }
    // Old reviews must not alter Alice's current-period score of 4.75.
    for (let i = 0; i < 5; i++) insert.run(ACTORS.alice.userId, 1, "2026-10", "2026-10-01T00:00:00.000Z");
    db.prepare("INSERT INTO picks (id, cleaner_id, property_id, slot) VALUES (1, 2, 1, 1), (2, 3, 2, 1)").run();
  });
  seed();
  return db;
}

export function context(db: ApplicationDatabase, actor: Actor): RunToolContext {
  return { db, ...ACTORS[actor], via: "slack" };
}
