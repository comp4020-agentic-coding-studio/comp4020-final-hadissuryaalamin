import { expect, it } from "vitest";
import { createConnection } from "../db/connection.ts";
import { createItem, updateItem } from "./catalogue.ts";
import { buildRequestOrders, orderLines } from "./orders.ts";
import { finishSession, saveCount, startSession } from "./sessions.ts";

it("makes one durable draft per supplier, groups unassigned lines and keeps retries stable", async () => {
  const db = createConnection(":memory:");
  db.exec("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'counter', 'hash', 'admin')");
  const { session } = await startSession(db, { type: "stock", userId: 1 });
  for (const [name, supplier] of [["Paper", "Woolworths"], ["Mop", "Bunnings"], ["Bag", null], ["Soap", null]] as const) {
    await createItem(db, { name, supplier, par: 4, category: "Cleaning" });
  }
  const foam = await createItem(db, { name: "Foam", category: "Cleaning" });
  expect(await buildRequestOrders(db, session.id)).toEqual([]);
  await finishSession(db, session.id);
  const orders = await buildRequestOrders(db, session.id);
  expect(orders.map(({ supplier, status }) => [supplier, status])).toEqual([
    ["Bunnings", "draft"], ["Unassigned", "draft"], ["Woolworths", "draft"],
  ]);
  const lines = await orderLines(db, orders[1]!.id);
  expect(lines.map(({ item_name, requested, ordered }) => [item_name, requested, ordered])).toEqual([["Bag", 4, 0], ["Soap", 4, 0]]);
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
  db.close();
});
