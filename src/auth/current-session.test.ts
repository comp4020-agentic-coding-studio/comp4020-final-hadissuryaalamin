import { describe, expect, it } from "vitest";
import type { ApplicationDatabase } from "../db/postgres.ts";
import { resolveCurrentSession } from "./current-session.ts";

function fakeDb(row: unknown, observed?: { userId?: unknown }) {
  return {
    prepare: (sql: string) => ({
      get: async (userId: unknown) => {
        expect(sql).toContain("FROM users");
        if (observed) observed.userId = userId;
        return row;
      },
    }),
  } as unknown as ApplicationDatabase;
}

describe("resolveCurrentSession", () => {
  it("returns the current database identity for a signed token", async () => {
    const seen: { userId?: unknown } = {};
    const db = fakeDb({ id: 7, username: "sam", role: "storekeeper" }, seen);
    expect(await resolveCurrentSession(db, { user_id: 7, role: "admin" })).toEqual({
      user_id: 7,
      username: "sam",
      role: "storekeeper",
    });
    expect(seen.userId).toBe(7);
  });

  it("returns null once the user no longer exists", async () => {
    expect(await resolveCurrentSession(fakeDb(undefined), { user_id: 9, role: "admin" })).toBeNull();
  });

  it("returns null for an unknown current role", async () => {
    expect(await resolveCurrentSession(fakeDb({ id: 9, username: "gone", role: "intern" }), { user_id: 9, role: "admin" })).toBeNull();
  });

  it("returns null without a signed payload", async () => {
    expect(await resolveCurrentSession(fakeDb({ id: 1, username: "a", role: "admin" }), null)).toBeNull();
  });
});
