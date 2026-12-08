import { expect, it } from "vitest";
import { createConnection } from "../db/connection.ts";
import { createItem, updateItem } from "./catalogue.ts";
import { buildRequestOrders, orderLines } from "./orders.ts";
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
