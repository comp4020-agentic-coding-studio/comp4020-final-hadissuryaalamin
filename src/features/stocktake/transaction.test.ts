import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { createConnection } from "../../db/connection.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { StocktakeError } from "./errors.ts";
import {
  STOCKTAKE_LOCK_KEY,
  requireStocktakeDatabase,
  withStocktakeTransaction,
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

describe("withStocktakeTransaction", () => {
  it("takes the single advisory transaction lock before any business statement", async () => {
    const log: string[] = [];
    const db = fakeDatabase(log);
    const result = await withStocktakeTransaction(db, async (client) => {
      await client.query("SELECT business_state");
      return 42;
    });

    expect(result).toBe(42);
    expect(log).toEqual([
      "begin",
      "SELECT pg_advisory_xact_lock($1, $2)",
      "SELECT business_state",
      "commit",
    ]);
    expect(STOCKTAKE_LOCK_KEY).toEqual([8020, 2]);
  });

  it("propagates failures so the database transaction rolls back", async () => {
    const log: string[] = [];
    const db = fakeDatabase(log);
    await expect(withStocktakeTransaction(db, async () => {
      throw new StocktakeError("count_submitted");
    })).rejects.toMatchObject({ code: "count_submitted" });
    expect(log).toEqual(["begin", "SELECT pg_advisory_xact_lock($1, $2)"]);
  });
});

describe("requireStocktakeDatabase", () => {
  it("refuses SQLite with stocktake_unavailable", () => {
    const db = createConnection(":memory:");
    expect(() => requireStocktakeDatabase(db)).toThrow(StocktakeError);
    try {
      requireStocktakeDatabase(db);
    } catch (error) {
      expect(error).toMatchObject({ code: "stocktake_unavailable", status: 503 });
    }
    db.close();
  });
});
