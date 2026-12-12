import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { changeDetail, recordEvent } from "./events.ts";
import type { StocktakeActor } from "./types.ts";

type Call = { text: string; values: unknown[] };

function captureClient(id = 41): { calls: Call[]; client: PoolClient } {
  const calls: Call[] = [];
  const client = {
    query: async (text: string, values: unknown[] = []) => {
      calls.push({ text: text.replace(/\s+/g, " ").trim(), values });
      return { rows: [{ id }] };
    },
  } as unknown as PoolClient;
  return { calls, client };
}

const storekeeper: StocktakeActor = { userId: 7, role: "storekeeper", via: "web" };
const system: StocktakeActor = { userId: null, role: "system", via: "system" };

describe("changeDetail", () => {
  it("keeps old, new and reason authoritative and keeps nonreserved extra fields", () => {
    expect(changeDetail({ par: 1 }, { par: 2 }, "Admin corrected the PAR", {
      old: "spoofed old",
      new: "spoofed new",
      reason: "spoofed reason",
      item_id: 9,
      source: "review",
    })).toEqual({
      item_id: 9,
      source: "review",
      old: { par: 1 },
      new: { par: 2 },
      reason: "Admin corrected the PAR",
    });
  });

  it("omits reason when it is not given, even if extras try to add one", () => {
    const detail = changeDetail({ par: 1 }, { par: 2 }, undefined, {
      reason: "spoofed reason",
      item_id: 9,
    });
    expect(detail).toEqual({ item_id: 9, old: { par: 1 }, new: { par: 2 } });
    expect(Object.hasOwn(detail, "reason")).toBe(false);
  });
});

describe("recordEvent", () => {
  it("inserts one append-only event with the trusted actor and JSON detail", async () => {
    const { calls, client } = captureClient(51);
    const detail = changeDetail({ par: 70 }, { par: 72 }, "Admin corrected the PAR");
    const id = await recordEvent(client, storekeeper, {
      action: "edit-item",
      entityType: "item",
      entityId: 9,
      detail,
    });

    expect(id).toBe(51);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain("INSERT INTO staycrew.stocktake_events");
    expect(calls[0].values).toEqual([
      7,
      "web",
      "edit-item",
      "item",
      9,
      JSON.stringify({ old: { par: 70 }, new: { par: 72 }, reason: "Admin corrected the PAR" }),
    ]);
  });

  it("records a system event with no user", async () => {
    const { calls, client } = captureClient();
    await recordEvent(client, system, {
      action: "purge-images",
      entityType: "image",
      entityId: 1,
      detail: { deleted: 3 },
    });
    expect(calls[0].values[0]).toBeNull();
    expect(calls[0].values[1]).toBe("system");
  });

  it("refuses an actor shape the permanent event table cannot store", async () => {
    const { client } = captureClient();
    await expect(recordEvent(client, { userId: null, role: "admin", via: "web" } as never, {
      action: "bad", entityType: "item", entityId: 1,
    })).rejects.toThrow(/system/i);
    await expect(recordEvent(client, { userId: 2, role: "admin", via: "system" } as never, {
      action: "bad", entityType: "item", entityId: 1,
    })).rejects.toThrow(/system/i);
  });
});
