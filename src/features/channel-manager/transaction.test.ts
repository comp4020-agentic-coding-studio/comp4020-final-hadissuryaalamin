import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { createConnection } from "../../db/connection.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { ChannelManagerError } from "./errors.ts";
import {
  CHANNEL_MANAGER_LOCK_KEY,
  requireChannelManagerDatabase,
  withChannelManagerTransaction,
} from "./transaction.ts";

function fakeDatabase(log: string[]): PostgresDatabase {
  const client = {
    query: async (text: string) => {
      log.push(text.replace(/\s+/g, " ").trim());
      return { rows: [] };
    },
  } as unknown as PoolClient;
  return {
    transaction: async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
      log.push("begin");
      const result = await work(client);
      log.push("commit");
      return result;
    },
  } as unknown as PostgresDatabase;
}

describe("withChannelManagerTransaction", () => {
  it("takes the (8020, 3) advisory lock before any business statement", async () => {
    const log: string[] = [];
    const result = await withChannelManagerTransaction(fakeDatabase(log), async (client) => {
      await client.query("SELECT business_state");
      return 42;
    });
    expect(result).toBe(42);
    expect(log).toEqual(["begin", "SELECT pg_advisory_xact_lock($1, $2)", "SELECT business_state", "commit"]);
    expect(CHANNEL_MANAGER_LOCK_KEY).toEqual([8020, 3]);
  });

  it("propagates failures so the transaction rolls back", async () => {
    const log: string[] = [];
    await expect(withChannelManagerTransaction(fakeDatabase(log), async () => {
      throw new ChannelManagerError("block_conflict");
    })).rejects.toMatchObject({ code: "block_conflict" });
    expect(log).toEqual(["begin", "SELECT pg_advisory_xact_lock($1, $2)"]);
  });
});

describe("requireChannelManagerDatabase", () => {
  it("refuses SQLite with channel_manager_unavailable", () => {
    const db = createConnection(":memory:");
    try {
      requireChannelManagerDatabase(db);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: "channel_manager_unavailable", status: 503 });
    }
    db.close();
  });
});
