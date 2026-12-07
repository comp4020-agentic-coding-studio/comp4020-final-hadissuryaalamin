import { expect, it } from "vitest";
import { createConnection } from "../db/connection.ts";
import { fileReport, listReports } from "./soiled-linen.ts";

it("records a stand-alone report and leaves stock, orders, and deliveries intact", async () => {
  const db = createConnection(":memory:");
  db.exec(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'counter', 'hash', 'admin');
    INSERT INTO stock_items (id, name, category, stocktake_type) VALUES (1, 'Sheet', 'Capital Linen', 'capital_linen');
    INSERT INTO stocktake_sessions (id, type, counted_by) VALUES (1, 'capital_linen', 1);
    INSERT INTO stock_counts (session_id, item_id, quantity) VALUES (1, 1, 7);
    INSERT INTO purchase_orders (id, reference, supplier, status) VALUES (1, 'ST-1', 'Linen', 'placed');
    INSERT INTO deliveries (order_id, received_by) VALUES (1, 1);`);
  const snapshot = () => ["stock_counts", "purchase_orders", "deliveries"].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  const before = snapshot();
  const report = await fileReport(db, { reportedBy: 1, arrivalDate: "2026-12-08", sheetType: "single-top", pieces: 3, deliveryReference: " optional-ref ", notes: " " });
  expect(report).toMatchObject({ reported_by: 1, arrival_date: "2026-12-08", sheet_type: "single-top", pieces: 3, delivery_reference: "optional-ref", notes: null });
  expect(await listReports(db)).toEqual([report]);
  expect(snapshot()).toEqual(before);
  db.close();
});

it.each([{ pieces: 0 }, { pieces: 2.5 }, { pieces: -1 }, { sheetType: "fitted" }, { arrivalDate: "2026-02-29" }])("refuses invalid input %o", async (patch) => {
  const db = createConnection(":memory:");
  await expect(fileReport(db, { reportedBy: 1, arrivalDate: "2026-12-08", sheetType: "plain", pieces: 2, ...patch })).rejects.toThrow();
  expect(await listReports(db)).toEqual([]);
  db.close();
});
