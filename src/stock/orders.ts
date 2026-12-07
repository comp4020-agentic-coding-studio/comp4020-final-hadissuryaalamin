import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { SHORTFALL_SQL, shortfallFor, toShortfall, type Shortfall } from "./shortfall.ts";
import type { StocktakeSession } from "./sessions.ts";

export type OrderStatus = "draft" | "requested" | "placed" | "received" | "cancelled";

export interface PurchaseOrder {
  id: number;
  reference: string;
  supplier: string;
  status: OrderStatus;
  created_from_session_id: number | null;
  requested_by: number | null;
  requested_at: string | null;
  slack_channel: string | null;
  slack_message_ts: string | null;
  placed_by: number | null;
  placed_at: string | null;
  created_at: string;
}

export interface PurchaseOrderLine {
  id: number;
  order_id: number;
  item_id: number;
  item_name: string;
  counted: number;
  requested: number;
  ordered: number;
}

export const ORDER_COLUMNS = `id, reference, supplier, status, created_from_session_id, requested_by, requested_at,
  slack_channel, slack_message_ts, placed_by, placed_at, created_at`;
const ORDERS_FOR_SESSION = `SELECT ${ORDER_COLUMNS} FROM purchase_orders WHERE created_from_session_id = ? ORDER BY id`;

export async function getOrder(db: ApplicationDatabase, id: number): Promise<PurchaseOrder | undefined> {
  return await db.prepare(`SELECT ${ORDER_COLUMNS} FROM purchase_orders WHERE id = ?`).get(id) as PurchaseOrder | undefined;
}

export async function orderLines(db: ApplicationDatabase, orderId: number): Promise<PurchaseOrderLine[]> {
  return await db.prepare("SELECT * FROM purchase_order_lines WHERE order_id = ? ORDER BY id").all(orderId) as PurchaseOrderLine[];
}

export function outstanding(line: { ordered: number; received: number }): number {
  return line.ordered - line.received;
}

export function received(order: { lines: { received: number }[] }): number {
  return order.lines.reduce((total, line) => total + line.received, 0);
}

function draftStatements(sessionId: number, shortfall: Shortfall[]) {
  const suppliers = new Map<string, Shortfall[]>();
  for (const line of shortfall) {
    const supplier = line.item.supplier ?? "Unassigned";
    const group = suppliers.get(supplier) ?? [];
    group.push(line);
    suppliers.set(supplier, group);
  }
  return [...suppliers.keys()].sort().flatMap((supplier, index) => {
    const reference = `ST-${sessionId}-${index + 1}`;
    return [
      { sql: "INSERT INTO purchase_orders (reference, supplier, created_from_session_id) VALUES (?, ?, ?)", args: [reference, supplier, sessionId] },
      ...suppliers.get(supplier)!.map(({ item, counted, short }) => ({
        sql: `INSERT INTO purchase_order_lines (order_id, item_id, item_name, counted, requested)
          VALUES ((SELECT id FROM purchase_orders WHERE reference = ?), ?, ?, ?, ?)`,
        args: [reference, item.id, item.name, counted, short],
      })),
    ];
  });
}

export async function buildRequestOrders(db: ApplicationDatabase, sessionId: number): Promise<PurchaseOrder[]> {
  return (await stageRequestOrders(db, sessionId, false))?.orders ?? [];
}

export async function stageRequestOrders(db: ApplicationDatabase, sessionId: number, finish: boolean): Promise<{
  session: StocktakeSession; newlyFinished: boolean; orders: PurchaseOrder[];
} | undefined> {
  const sessionSql = "SELECT * FROM stocktake_sessions WHERE id = ?";
  const finishSql = "UPDATE stocktake_sessions SET status = 'finished', finished_at = ? WHERE id = ? RETURNING *";
  if (db instanceof PostgresDatabase) return db.transaction(async () => {
    let session = await db.prepare(`${sessionSql} FOR NO KEY UPDATE`).get(sessionId) as StocktakeSession | undefined;
    if (!session || (!finish && session.status !== "finished")) return undefined;
    const newlyFinished = finish && session.status === "open";
    if (newlyFinished) session = await db.prepare(finishSql).get(new Date().toISOString(), sessionId) as StocktakeSession;
    const orders = await db.prepare(ORDERS_FOR_SESSION).all(sessionId) as PurchaseOrder[];
    if (orders.length || (finish && !newlyFinished)) return { session, newlyFinished, orders };
    for (const { sql, args } of draftStatements(sessionId, await shortfallFor(db, sessionId))) await db.prepare(sql).run(...args);
    return { session, newlyFinished, orders: await db.prepare(ORDERS_FOR_SESSION).all(sessionId) as PurchaseOrder[] };
  });
  return db.transaction(() => {
    let session = db.prepare(sessionSql).get(sessionId) as StocktakeSession | undefined;
    if (!session || (!finish && session.status !== "finished")) return undefined;
    const newlyFinished = finish && session.status === "open";
    if (newlyFinished) session = db.prepare(finishSql).get(new Date().toISOString(), sessionId) as StocktakeSession;
    const orders = db.prepare(ORDERS_FOR_SESSION).all(sessionId) as PurchaseOrder[];
    if (orders.length || (finish && !newlyFinished)) return { session, newlyFinished, orders };
    const shortages = toShortfall(db.prepare(SHORTFALL_SQL).all(sessionId));
    for (const { sql, args } of draftStatements(sessionId, shortages)) db.prepare(sql).run(...args);
    return { session, newlyFinished, orders: db.prepare(ORDERS_FOR_SESSION).all(sessionId) as PurchaseOrder[] };
  }).immediate();
}
