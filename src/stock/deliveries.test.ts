import { expect, it } from "vitest";
import { createConnection } from "../db/connection.ts";
import { orderWithTotals, recordDelivery } from "./deliveries.ts";

it("records partial and final receipts, refuses over-receipts, and derives totals from delivery rows", async () => {
  const db = createConnection(":memory:");
  db.exec(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'Dani', 'hash', 'admin');
    INSERT INTO stock_items (id, name, category, stocktake_type) VALUES (1, 'Mop', 'Cleaning', 'stock'), (2, 'Paper', 'Cleaning', 'stock');
    INSERT INTO purchase_orders (id, reference, supplier, status) VALUES (1, 'ST-1', 'Local', 'placed');
    INSERT INTO purchase_order_lines (id, order_id, item_id, item_name, counted, requested, ordered) VALUES
      (1, 1, 1, 'Mop', 0, 10, 6), (2, 1, 2, 'Paper', 0, 3, 3);`);
  const receive = (lines: { order_line_id: number; quantity: number }[]) => recordDelivery(db, 1, { receivedBy: 1, lines });
  const first = await receive([{ order_line_id: 1, quantity: 2 }]);
  expect(first).toMatchObject({ ok: true, delivery: { received_by: 1 } });
  expect(await orderWithTotals(db, 1)).toMatchObject({ status: "placed", received: 2, lines: [
    { requested: 10, ordered: 6, received: 2, outstanding: 4 }, { received: 0, outstanding: 3 },
  ] });

  expect(await receive([{ order_line_id: 2, quantity: 3 }, { order_line_id: 1, quantity: 5 }])).toMatchObject({ ok: false, reason: "over-receive" });
  expect(await receive([{ order_line_id: 1, quantity: 3 }, { order_line_id: 1, quantity: 3 }])).toMatchObject({ ok: false, reason: "invalid-lines" });
  expect(db.prepare("SELECT count(*) AS n FROM deliveries").get()).toEqual({ n: 1 });
  expect(db.prepare("SELECT order_line_id, quantity FROM delivery_lines").all()).toEqual([{ order_line_id: 1, quantity: 2 }]);
  expect(await orderWithTotals(db, 1)).toMatchObject({ status: "placed", outstanding: 7 });
  expect(await receive([{ order_line_id: 1, quantity: 4 }, { order_line_id: 2, quantity: 3 }])).toMatchObject({ ok: true });
  expect(await orderWithTotals(db, 1)).toMatchObject({ status: "received", received: 9, outstanding: 0 });

  if (!first.ok) throw new Error("Expected the first delivery to exist");
  db.prepare("DELETE FROM deliveries WHERE id = ?").run(first.delivery.id);
  expect(await orderWithTotals(db, 1)).toMatchObject({ received: 7, outstanding: 2, lines: [{ received: 4, outstanding: 2 }, { outstanding: 0 }] });
  expect(await receive([{ order_line_id: 1, quantity: 2 }])).toMatchObject({ ok: false, reason: "not-open" });
  db.close();
});

it("requires zero outstanding on every line even when historical discrepancies cancel out", async () => {
  const db = createConnection(":memory:");
  try {
    db.exec(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'Dani', 'hash', 'admin');
      INSERT INTO stock_items (id, name, category, stocktake_type) VALUES
        (1, 'Mop', 'Cleaning', 'stock'), (2, 'Paper', 'Cleaning', 'stock'), (3, 'Wipes', 'Cleaning', 'stock');
      INSERT INTO purchase_orders (id, reference, supplier, status) VALUES (1, 'ST-1', 'Local', 'placed');
      INSERT INTO purchase_order_lines (id, order_id, item_id, item_name, counted, requested, ordered) VALUES
        (1, 1, 1, 'Mop', 0, 2, 2), (2, 1, 2, 'Paper', 0, 1, 1), (3, 1, 3, 'Wipes', 0, 1, 1);
      INSERT INTO deliveries (id, order_id, received_by) VALUES (1, 1, 1);
      INSERT INTO delivery_lines (delivery_id, order_line_id, quantity) VALUES (1, 1, 3);`);
    expect(await recordDelivery(db, 1, { receivedBy: 1, lines: [{ order_line_id: 3, quantity: 1 }] })).toMatchObject({ ok: true });
    expect(await orderWithTotals(db, 1)).toMatchObject({ status: "placed", outstanding: 0, lines: [
      { outstanding: -1 }, { outstanding: 1 }, { outstanding: 0 },
    ] });
  } finally { db.close(); }
});
