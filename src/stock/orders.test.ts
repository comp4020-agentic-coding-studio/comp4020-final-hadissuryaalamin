import { expect, it } from "vitest";
import { createConnection } from "../db/connection.ts";
import { createItem, updateItem } from "./catalogue.ts";
import { buildRequestOrders, editOrder, orderLines } from "./orders.ts";
import { finishSession, saveCount, startSession } from "./sessions.ts";

it("makes one durable draft per supplier, groups unassigned lines and keeps retries stable", async () => {
  const db = createConnection(":memory:");
  db.exec("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'counter', 'hash', 'admin')");
  const { session } = await startSession(db, { type: "stock", userId: 1 });
  for (const [name, supplier] of [["Paper", "Woolworths"], ["Wipes", "woolworths"], ["Mop", "Bunnings"], ["Bag", null], ["Soap", null], ["Brush", "Unassigned"]] as const) {
    await createItem(db, { name, supplier, par: 4, category: "Cleaning" });
  }
  const foam = await createItem(db, { name: "Foam", category: "Cleaning" });
  expect(await buildRequestOrders(db, session.id)).toEqual([]);
  expect(await finishSession(db, session.id)).toMatchObject({ status: "finished" });
  expect(db.prepare("SELECT count(*) AS n FROM purchase_orders WHERE created_from_session_id = ?").get(session.id)).toEqual({ n: 4 });
  const orders = await buildRequestOrders(db, session.id);
  expect(orders.map(({ supplier, status }) => [supplier, status])).toEqual([
    ["Bunnings", "draft"], ["Unassigned", "draft"], ["Unassigned (no supplier)", "draft"], ["Woolworths", "draft"],
  ]);
  expect((await orderLines(db, orders[1]!.id)).map((line) => line.item_name)).toEqual(["Brush"]);
  const lines = await orderLines(db, orders[2]!.id);
  expect(lines.map(({ item_name, requested, ordered }) => [item_name, requested, ordered])).toEqual([["Bag", 4, 0], ["Soap", 4, 0]]);
  expect((await orderLines(db, orders[3]!.id)).map((line) => line.item_name)).toEqual(["Paper", "Wipes"]);
  await updateItem(db, foam.id, { par: 10, supplier: "New supplier" });
  expect(await buildRequestOrders(db, session.id)).toEqual(orders);
  db.close();
});

it("creates no order when the count meets par", async () => {
  const db = createConnection(":memory:");
  db.exec("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'counter', 'hash', 'admin')");
  const { session } = await startSession(db, { type: "stock", userId: 1 });
  const item = await createItem(db, { name: "Paper", category: "Cleaning", par: 4 });
  await saveCount(db, session.id, item.id, 4);
  await finishSession(db, session.id);
  expect(await buildRequestOrders(db, session.id)).toEqual([]);
  await updateItem(db, item.id, { par: 8 });
  expect(await buildRequestOrders(db, session.id)).toEqual([]);
  expect(db.prepare("SELECT count(*) AS n FROM purchase_orders").get()).toEqual({ n: 0 });
  db.close();
});

it.each([
  { ageMs: 5_000, place: false, allowed: false },
  { ageMs: 5_000, place: true, allowed: false },
  { ageMs: 65_000, place: false, allowed: true },
  { ageMs: 65_000, place: true, allowed: true },
])("allows an edit or placement only after the Slack lease expires (%j)", async ({ ageMs, place, allowed }) => {
  const db = createConnection(":memory:");
  try {
    db.exec("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'counter', 'hash', 'admin')");
    const { session } = await startSession(db, { type: "stock", userId: 1 });
    await createItem(db, { name: "Paper", category: "Cleaning", par: 4 });
    await finishSession(db, session.id);
    const [order] = await buildRequestOrders(db, session.id);
    const [line] = await orderLines(db, order!.id);
    db.prepare("UPDATE purchase_orders SET status = 'requested', slack_attempt_id = 'send', slack_attempt_at = ? WHERE id = ?")
      .run(new Date(Date.now() - ageMs).toISOString(), order!.id);

    const result = await editOrder(db, order!.id, { place, userId: 1, lines: [{ order_line_id: line!.id, ordered: 4 }] });
    expect(result).toMatchObject(allowed ? { ok: true } : { ok: false, status: 409 });
    expect(await orderLines(db, order!.id)).toMatchObject([{ ordered: allowed ? 4 : 0 }]);
    expect(db.prepare("SELECT status, slack_attempt_id FROM purchase_orders WHERE id = ?").get(order!.id)).toEqual({
      status: allowed && place ? "placed" : "requested",
      slack_attempt_id: allowed ? null : "send",
    });
  } finally { db.close(); }
});
