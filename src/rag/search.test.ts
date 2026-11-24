import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PostgresDatabase } from "../db/postgres.ts";

const { embedMock, relevanceMock } = vi.hoisted(() => ({ embedMock: vi.fn(), relevanceMock: vi.fn() }));
vi.mock("./embeddings.ts", async (original) => ({ ...await original<typeof import("./embeddings.ts")>(), embed: embedMock }));
vi.mock("./relevance.ts", async (original) => ({ ...await original<typeof import("./relevance.ts")>(), relevanceScores: relevanceMock }));
const { searchManuals } = await import("./search.ts");

let db: PostgresDatabase;
const rows = (values: Record<string, unknown>[]) => ({ rows: values, rowCount: values.length, command: "SELECT", oid: 0, fields: [] });
beforeEach(() => {
  vi.clearAllMocks();
  db = new PostgresDatabase("postgresql://fixture:unused@127.0.0.1/unused");
  embedMock.mockResolvedValue(Array(384).fill(1)); relevanceMock.mockResolvedValue([1]);
});
afterEach(async () => { vi.restoreAllMocks(); await db.close(); });

it("uses general scope without a property ID for an authenticated zero-claim cleaner", async () => {
  const query = vi.spyOn(db, "query").mockResolvedValueOnce(rows([{ allowed: 1 }])).mockResolvedValueOnce(rows([
    { id: 7, property_id: null, scope: "general", source: "Lost and Found SOP", fictional: true, chunk_index: 1,
      chunk_text: "Notify the Admin.", similarity: 0.9 },
  ]));
  const result = await searchManuals({ db, userId: 4, role: "cleaner" }, { query: "What if I find a wallet?" });
  expect(result).toMatchObject({ status: "ok", chunks: [expect.objectContaining({ scope: "general", property_id: null })] });
  expect(query.mock.calls[0][1]).toEqual([null, 4]);
  expect(query.mock.calls[1][1]?.slice(0, 2)).toEqual([null, 4]);
  expect(embedMock).toHaveBeenCalledWith("What if I find a wallet?", "query");
});

it("denies an unknown account before running embedding or returning document text", async () => {
  const query = vi.spyOn(db, "query").mockResolvedValueOnce(rows([]));
  const result = await searchManuals({ db, userId: 999, role: "admin" }, { query: "What if I find a wallet?" });
  expect(result.status).toBe("forbidden"); expect(result.chunks).toEqual([]);
  expect(query).toHaveBeenCalledTimes(1); expect(embedMock).not.toHaveBeenCalled(); expect(relevanceMock).not.toHaveBeenCalled();
});

it("does not broaden a denied property search into shared SOPs", async () => {
  const query = vi.spyOn(db, "query").mockResolvedValueOnce(rows([]));
  const result = await searchManuals({ db, userId: 4, role: "cleaner" }, { property_id: 1, scope: "general", role: "admin", query: "Where is the key?" });
  expect(result.status).toBe("forbidden"); expect(result.chunks).toEqual([]);
  expect(query.mock.calls[0][1]).toEqual([1, 4]); expect(query).toHaveBeenCalledTimes(1); expect(embedMock).not.toHaveBeenCalled();
});

it("rejects explicit invalid property IDs instead of treating them as general scope", async () => {
  const query = vi.spyOn(db, "query");
  for (const property_id of [null, 0, -1, 1.5, "1", NaN]) {
    expect((await searchManuals({ db, userId: 4, role: "cleaner" }, { property_id, query: "What if I find a wallet?" })).status).toBe("invalid_input");
  }
  expect(query).not.toHaveBeenCalled(); expect(embedMock).not.toHaveBeenCalled();
});
