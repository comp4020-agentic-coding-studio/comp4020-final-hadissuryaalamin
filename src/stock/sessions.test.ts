import { describe, expect, it } from "vitest";
import { createConnection } from "../db/connection.ts";
import { createItem } from "./catalogue.ts";
import { finishSession, openSession, saveCount, startSession } from "./sessions.ts";

function world() {
  const db = createConnection(":memory:");
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'sam', 'hash', 'admin')").run();
  return db;
}

describe("stocktake sessions", () => {
  it("identifies the existing open session and allows another type alongside it", async () => {
    const db = world();
    const [first, second] = await Promise.all([
      startSession(db, { type: "stock", userId: 1 }),
      startSession(db, { type: "stock", userId: 1 }),
    ]);
    expect(first).toMatchObject({ ok: true, session: { counted_by: 1, status: "open", finished_at: null } });
    expect(second).toEqual({ ok: false, reason: "already-open", session: first.session });
    expect(await startSession(db, { type: "capital_linen", userId: 1 })).toMatchObject({ ok: true });
    expect(await openSession(db, "stock")).toEqual({ ...first.session, counts: [] });
    expect(await openSession(db, "capital_linen")).toMatchObject({ type: "capital_linen", counts: [] });
  });

  it("replaces a count for an item without a par and freezes it when finished", async () => {
    const db = world();
    const { session } = await startSession(db, { type: "stock", userId: 1 });
    const { id: itemId } = await createItem(db, { name: "Foam handwash", category: "Consumables" });
    await expect(saveCount(db, session.id, itemId, 3)).resolves.toMatchObject({ ok: true });
    await expect(saveCount(db, session.id, itemId, 5)).resolves.toMatchObject({ ok: true });
    expect((await openSession(db, "stock"))?.counts).toEqual([expect.objectContaining({ item_id: itemId, quantity: 5 })]);

    const finished = await finishSession(db, session.id);
    expect(finished).toMatchObject({ status: "finished", finished_at: expect.any(String) });
    expect(await finishSession(db, session.id)).toEqual(finished);
    expect(await saveCount(db, session.id, itemId, 6)).toEqual({ ok: false, reason: "finished" });
    expect(await openSession(db, "stock")).toBeUndefined();
    expect(db.prepare("SELECT quantity FROM stock_counts WHERE session_id = ?").get(session.id)).toEqual({ quantity: 5 });
    expect(await startSession(db, { type: "stock", userId: 1 })).toMatchObject({ ok: true });
  });

  it("refuses counts from another type, missing targets and invalid quantities", async () => {
    const db = world();
    const { session } = await startSession(db, { type: "stock", userId: 1 });
    const { id: linenId } = await createItem(db, { name: "Towel", category: "Capital Linen" });
    expect(await saveCount(db, session.id, linenId, 4)).toEqual({ ok: false, reason: "wrong-type" });
    expect(await saveCount(db, session.id, 999, 4)).toEqual({ ok: false, reason: "item-not-found" });
    expect(await saveCount(db, 999, linenId, 4)).toEqual({ ok: false, reason: "session-not-found" });
    expect(await saveCount(db, session.id, linenId, 1.5)).toEqual({ ok: false, reason: "invalid-quantity" });
    expect((await openSession(db, "stock"))?.counts).toEqual([]);
  });

  it("keeps the session and its counts when the counter's account is deleted", async () => {
    const db = world();
    const { session } = await startSession(db, { type: "stock", userId: 1 });
    const item = await createItem(db, { name: "Mop", category: "Cleaning" });
    await saveCount(db, session.id, item.id, 4);
    db.prepare("DELETE FROM users WHERE id = ?").run(1);
    expect(await openSession(db, "stock")).toMatchObject({ counted_by: null, counts: [{ quantity: 4 }] });
  });
});
