import { describe, expect, it } from "vitest";
import { createConnection } from "../db/connection.ts";
import { grantsFor, grantTool, hasToolAccess, revokeTool } from "./access.ts";

function freshDb() {
  return createConnection(":memory:");
}

function insertUser(db: ReturnType<typeof freshDb>, username: string): number {
  const result = db
    .prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)")
    .run(username, "hash", "cleaner");
  return Number(result.lastInsertRowid);
}

describe("tool access grants", () => {
  it("returns false before a grant and true after one", async () => {
    const db = freshDb();
    const id = insertUser(db, "sam");
    expect(await hasToolAccess(db, id, "stocktake-delivery")).toBe(false);
    await grantTool(db, id, "stocktake-delivery", "sr_buddy");
    expect(await hasToolAccess(db, id, "stocktake-delivery")).toBe(true);
  });

  it("is idempotent: granting twice leaves one row", async () => {
    const db = freshDb();
    const id = insertUser(db, "sam");
    await grantTool(db, id, "stocktake-delivery", "sr_buddy");
    await grantTool(db, id, "stocktake-delivery", "sr_buddy");
    const count = db.prepare("SELECT COUNT(*) AS n FROM tool_access").get() as { n: number };
    expect(count.n).toBe(1);
    expect(await grantsFor(db, id)).toEqual(["stocktake-delivery"]);
  });

  it("revoking a grant that does not exist is not an error", async () => {
    const db = freshDb();
    const id = insertUser(db, "sam");
    await expect(revokeTool(db, id, "stocktake-delivery")).resolves.toBeUndefined();
  });

  it("removes access on revoke and keeps other users' grants", async () => {
    const db = freshDb();
    const a = insertUser(db, "a");
    const b = insertUser(db, "b");
    await grantTool(db, a, "stocktake-delivery", "sr_buddy");
    await grantTool(db, b, "stocktake-delivery", "sr_buddy");
    await revokeTool(db, a, "stocktake-delivery");
    expect(await hasToolAccess(db, a, "stocktake-delivery")).toBe(false);
    expect(await hasToolAccess(db, b, "stocktake-delivery")).toBe(true);
  });
});
