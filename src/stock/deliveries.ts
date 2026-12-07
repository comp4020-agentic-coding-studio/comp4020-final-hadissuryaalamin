import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { ORDER_COLUMNS, isOrderLineQuantity, outstanding, received, type OrderStatus, type PurchaseOrder, type PurchaseOrderLine } from "./orders.ts";

export interface DeliveryLineInput { order_line_id: number; quantity: number }
interface DeliveryInput { receivedBy: number; notes?: string | null; lines: DeliveryLineInput[] }
interface Delivery {
  id: number;
  order_id: number;
  received_by: number | null;
  notes: string | null;
  created_at: string;
}

type LineTotals = PurchaseOrderLine & { received: number; outstanding: number };
type OrderTotals = PurchaseOrder & { received: number; outstanding: number; lines: LineTotals[] };
type DeliveryResult = { ok: true; delivery: Delivery } |
  { ok: false; reason: "not-found" | "not-open" | "invalid-lines" } |
  { ok: false; reason: "over-receive"; line: LineTotals };

const RECEIVED_SQL = "COALESCE((SELECT SUM(d.quantity) FROM delivery_lines d WHERE d.order_line_id = l.id), 0)";
const LINES_SQL = `SELECT l.*, ${RECEIVED_SQL} AS received FROM purchase_order_lines l WHERE l.order_id = ? ORDER BY l.id`;
const ORDER_TOTALS_SQL = `SELECT ${ORDER_COLUMNS.split(",").map((column) => `o.${column.trim()}`).join(", ")},
  l.id AS line_id, l.item_id, l.item_name, l.counted, l.requested, l.ordered, ${RECEIVED_SQL} AS received
  FROM purchase_orders o LEFT JOIN purchase_order_lines l ON l.order_id = o.id`;
const TOTALS_ORDER = " ORDER BY o.id DESC, l.id";

type OrderTotalRow = PurchaseOrder & Omit<LineTotals, "id" | "order_id" | "outstanding"> & { line_id: number | null };

function totalsFromRows(rows: unknown[]): OrderTotals[] {
  const orders = new Map<number, OrderTotals>();
  for (const { line_id, item_id, item_name, counted, requested, ordered, received: total, ...order } of rows as OrderTotalRow[]) {
    const current = orders.get(order.id) ?? { ...order, lines: [], received: 0, outstanding: 0 };
    if (line_id !== null) {
      const line = { id: line_id, order_id: order.id, item_id, item_name, counted, requested, ordered, received: total };
      const remaining = outstanding(line);
      current.lines.push({ ...line, outstanding: remaining });
      current.outstanding += remaining;
    }
    orders.set(order.id, current);
  }
  return [...orders.values()].map((order) => ({ ...order, received: received(order) }));
}

export async function orderWithTotals(db: ApplicationDatabase, id: number): Promise<OrderTotals | undefined> {
  return totalsFromRows(await db.prepare(`${ORDER_TOTALS_SQL} WHERE o.id = ?${TOTALS_ORDER}`).all(id))[0];
}

export async function listOrdersWithTotals(db: ApplicationDatabase, status?: OrderStatus): Promise<OrderTotals[]> {
  const where = status ? " WHERE o.status = ?" : "";
  return totalsFromRows(await db.prepare(ORDER_TOTALS_SQL + where + TOTALS_ORDER).all(...(status ? [status] : [])));
}

type LinesCheck = Extract<DeliveryResult, { ok: false }> | { ok: true; complete: boolean };

function checkDeliveryLines(lines: (PurchaseOrderLine & { received: number })[], delivered: DeliveryLineInput[]): LinesCheck {
  const byId = new Map(lines.map((line) => [line.id, line]));
  const quantities = new Map(delivered.map((line) => [line.order_line_id, line.quantity]));
  for (const [id, quantity] of quantities) {
    const line = byId.get(id);
    if (!line) return { ok: false, reason: "invalid-lines" };
    const remaining = outstanding(line);
    if (quantity > remaining) return { ok: false, reason: "over-receive", line: { ...line, outstanding: remaining } };
  }
  return { ok: true, complete: lines.every((line) => outstanding(line) === (quantities.get(line.id) ?? 0)) };
}

export async function recordDelivery(db: ApplicationDatabase, orderId: number, input: DeliveryInput): Promise<DeliveryResult> {
  const { lines, receivedBy, notes } = input;
  if (!lines.length || new Set(lines.map((line) => line.order_line_id)).size !== lines.length ||
    lines.some((line) => !Number.isSafeInteger(line.order_line_id) || line.order_line_id <= 0 || !isOrderLineQuantity(line.quantity, 1))) {
    return { ok: false, reason: "invalid-lines" };
  }
  const orderSql = "SELECT status FROM purchase_orders WHERE id = ?";
  const deliverySql = "INSERT INTO deliveries (order_id, received_by, notes) VALUES (?, ?, ?) RETURNING *";
  const lineSql = "INSERT INTO delivery_lines (delivery_id, order_line_id, quantity) VALUES (?, ?, ?)";
  const completeSql = "UPDATE purchase_orders SET status = 'received' WHERE id = ?";
  const args = [orderId, receivedBy, notes?.trim() || null];

  if (db instanceof PostgresDatabase) return db.transaction(async () => {
    const order = await db.prepare(`${orderSql} FOR NO KEY UPDATE`).get(orderId) as { status: OrderStatus } | undefined;
    if (!order) return { ok: false, reason: "not-found" };
    if (order.status !== "placed") return { ok: false, reason: "not-open" };
    const checked = checkDeliveryLines(await db.prepare(LINES_SQL).all(orderId) as LineTotals[], lines);
    if (!checked.ok) return checked;
    const delivery = await db.prepare(deliverySql).get(...args) as Delivery;
    for (const line of lines) await db.prepare(lineSql).run(delivery.id, line.order_line_id, line.quantity);
    if (checked.complete) await db.prepare(completeSql).run(orderId);
    return { ok: true, delivery };
  });

  return db.transaction((): DeliveryResult => {
    const order = db.prepare(orderSql).get(orderId) as { status: OrderStatus } | undefined;
    if (!order) return { ok: false, reason: "not-found" };
    if (order.status !== "placed") return { ok: false, reason: "not-open" };
    const checked = checkDeliveryLines(db.prepare(LINES_SQL).all(orderId) as LineTotals[], lines);
    if (!checked.ok) return checked;
    const delivery = db.prepare(deliverySql).get(...args) as Delivery;
    for (const line of lines) db.prepare(lineSql).run(delivery.id, line.order_line_id, line.quantity);
    if (checked.complete) db.prepare(completeSql).run(orderId);
    return { ok: true, delivery };
  }).immediate();
}
