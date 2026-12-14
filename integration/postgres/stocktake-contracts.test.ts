import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import { StocktakeError } from "../../src/features/stocktake/errors.ts";
import { changeDetail, recordEvent } from "../../src/features/stocktake/events.ts";
import { withStocktakeTransaction } from "../../src/features/stocktake/transaction.ts";
import type { StocktakeActor } from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

const actor = (userId: number): StocktakeActor => ({ userId, role: "admin", via: "web" });
const system: StocktakeActor = { userId: null, role: "system", via: "system" };

async function eventCount(): Promise<number> {
  return Number((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_events")).rows[0].count);
}

beforeAll(async () => {
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1")]);
});

beforeEach(async () => {
  await fixture.reset();
});

afterAll(async () => {
  await fixture.reset();
  await Promise.all([owner.close(), runtime.close()]);
});

describe("Stocktake transaction boundary", () => {
  it("holds the reserved advisory lock for the whole transaction", async () => {
    const held = await withStocktakeTransaction(runtime, async (client) => {
      const row = (await client.query(
        `SELECT count(*) AS count FROM pg_locks
         WHERE locktype = 'advisory' AND classid = 8020 AND objid = 2
           AND pid = pg_backend_pid()`,
      )).rows[0];
      return Number(row.count);
    });
    expect(held).toBeGreaterThanOrEqual(1);
  });

  it("leaves no business event when the transaction fails", async () => {
    const userId = await fixture.user("admin");
    await expect(withStocktakeTransaction(runtime, async (client) => {
      await recordEvent(client, actor(userId), {
        action: "create-category", entityType: "category", entityId: 1, detail: { new: { name: "Rolled back" } },
      });
      throw new StocktakeError("invalid_input", { fields: [{ field: "name", message: "Rejected" }] });
    })).rejects.toBeInstanceOf(StocktakeError);
    expect(await eventCount()).toBe(0);
  });
});

describe("Stocktake permanent events", () => {
  it("records one event for a successful mutation and none for a retry", async () => {
    const userId = await fixture.user("admin");
    const name = "Contract retry category";

    // The operation is idempotent under the shared lock: the retry finds the
    // committed row and returns it without writing a second event.
    const applyOnce = async (): Promise<number> => withStocktakeTransaction(runtime, async (client) => {
      const existing = (await client.query(
        "SELECT id FROM staycrew.stocktake_categories WHERE name = $1", [name],
      )).rows[0];
      if (existing) return Number(existing.id);
      const inserted = (await client.query(
        "INSERT INTO staycrew.stocktake_categories (name) VALUES ($1) RETURNING id", [name],
      )).rows[0];
      await recordEvent(client, actor(userId), {
        action: "create-category",
        entityType: "category",
        entityId: Number(inserted.id),
        detail: changeDetail(null, { name }, "Created in a contract test"),
      });
      return Number(inserted.id);
    });

    const [first, second] = await Promise.all([applyOnce(), applyOnce()]);
    expect(first).toBe(second);
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_categories WHERE name = $1", [name])).rows[0].count).toBe(1);
    expect(await eventCount()).toBe(1);

    const event = (await owner.query(
      `SELECT actor_id, via, action, entity_type, entity_id, detail
       FROM staycrew.stocktake_events`,
    )).rows[0];
    expect(Number(event.actor_id)).toBe(userId);
    expect(event).toMatchObject({
      via: "web",
      action: "create-category",
      entity_type: "category",
      entity_id: first,
      detail: { old: null, new: { name }, reason: "Created in a contract test" },
    });
  });

  it("stores a system event without a user", async () => {
    await withStocktakeTransaction(runtime, async (client) => {
      await recordEvent(client, system, {
        action: "purge-images", entityType: "image", entityId: 1, detail: { deleted: 3, failed: 0 },
      });
    });
    const event = (await owner.query(
      "SELECT actor_id, via FROM staycrew.stocktake_events",
    )).rows[0];
    expect(event).toEqual({ actor_id: null, via: "system" });
  });
});
