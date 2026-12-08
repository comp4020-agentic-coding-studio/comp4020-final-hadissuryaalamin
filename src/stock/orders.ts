import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { SHORTFALL_SQL, shortfallFor, toShortfall, type Shortfall } from "./shortfall.ts";
import type { StocktakeSession } from "./sessions.ts";

export const ORDER_STATUSES = ["draft", "requested", "placed", "received", "cancelled"] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];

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

export function isOrderLineQuantity(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= 2_147_483_647;
}

export interface OrderedQuantity { order_line_id: number; ordered: number }

type OrderEditResult = { ok: true } | { ok: false; status: 400 | 404 | 409; error: string };
type OrderEdit = { lines: OrderedQuantity[]; place: boolean; userId: number };
type EditableOrder = { status: OrderStatus; slack_attempt_id: string | null; slack_available: boolean | number | null };

const SLACK_LEASE_MS = 60_000;
export const SLACK_ATTEMPT_AVAILABLE_SQL = "(slack_attempt_id IS NULL OR slack_attempt_at <= ?)";

export function slackAttemptCutoff(now: number): string {
  return new Date(now - SLACK_LEASE_MS).toISOString();
}

function validateOrderEdit(order: EditableOrder | undefined, lines: PurchaseOrderLine[], patch: OrderEdit): OrderEditResult {
  if (!order) return { ok: false, status: 404, error: "That order does not exist." };
  if ((order.status !== "draft" && order.status !== "requested") || !order.slack_available) {
    return { ok: false, status: 409, error: "Only draft or requested orders with no Slack update in progress can be edited or placed." };
  }
  const edits = new Map(patch.lines.map(({ order_line_id, ordered }) => [order_line_id, ordered]));
  const ids = new Set(lines.map(({ id }) => id));
  if (edits.size !== patch.lines.length || patch.lines.some(({ order_line_id, ordered }) => !ids.has(order_line_id) || !isOrderLineQuantity(ordered, 0))) {
    return { ok: false, status: 400, error: "Send each order line only once with a valid ordered quantity." };
  }
  if (patch.place && !lines.some((line) => (edits.get(line.id) ?? line.ordered) > 0)) {
    return { ok: false, status: 400, error: "Set a positive ordered quantity on at least one line before placing the order." };
  }
  return { ok: true };
}

export async function editOrder(db: ApplicationDatabase, orderId: number, patch: OrderEdit): Promise<OrderEditResult> {
  const orderSql = `SELECT status, slack_attempt_id, ${SLACK_ATTEMPT_AVAILABLE_SQL} AS slack_available FROM purchase_orders WHERE id = ?`;
  const linesSql = "SELECT * FROM purchase_order_lines WHERE order_id = ?";
  const updateSql = "UPDATE purchase_order_lines SET ordered = ? WHERE id = ?";
  const placeSql = "UPDATE purchase_orders SET status = 'placed', placed_by = ?, placed_at = ? WHERE id = ?";
  // Fence off a late Slack completion before applying a successful edit.
  const clearLeaseSql = "UPDATE purchase_orders SET slack_attempt_id = NULL, slack_attempt_at = NULL WHERE id = ?";
  if (db instanceof PostgresDatabase) return db.transaction(async () => {
    const order = await db.prepare(`${orderSql} FOR NO KEY UPDATE`).get(slackAttemptCutoff(Date.now()), orderId) as EditableOrder | undefined;
    const checked = validateOrderEdit(order, await db.prepare(linesSql).all(orderId) as PurchaseOrderLine[], patch);
    if (!checked.ok) return checked;
    if (order?.slack_attempt_id != null) await db.prepare(clearLeaseSql).run(orderId);
    for (const line of patch.lines) await db.prepare(updateSql).run(line.ordered, line.order_line_id);
    if (patch.place) await db.prepare(placeSql).run(patch.userId, new Date().toISOString(), orderId);
    return { ok: true };
  });
  return db.transaction((): OrderEditResult => {
    const order = db.prepare(orderSql).get(slackAttemptCutoff(Date.now()), orderId) as EditableOrder | undefined;
    const checked = validateOrderEdit(order, db.prepare(linesSql).all(orderId) as PurchaseOrderLine[], patch);
    if (!checked.ok) return checked;
    if (order?.slack_attempt_id != null) db.prepare(clearLeaseSql).run(orderId);
    for (const line of patch.lines) db.prepare(updateSql).run(line.ordered, line.order_line_id);
    if (patch.place) db.prepare(placeSql).run(patch.userId, new Date().toISOString(), orderId);
    return { ok: true };
  }).immediate();
}

function draftStatements(sessionId: number, shortfall: Shortfall[]) {
  const suppliers = new Map<string | null, { name: string; lines: Shortfall[] }>();
  for (const line of shortfall) {
    const key = line.item.supplier?.toLowerCase() ?? null;
    const group = suppliers.get(key) ?? { name: line.item.supplier ?? "Unassigned", lines: [] };
    group.lines.push(line);
    suppliers.set(key, group);
  }
  const unassigned = suppliers.get(null);
  if (unassigned && suppliers.has("unassigned")) {
    unassigned.name = "Unassigned (no supplier)";
    for (let suffix = 2; suppliers.has(unassigned.name.toLowerCase()); suffix += 1) {
      unassigned.name = `Unassigned (no supplier ${suffix})`;
    }
  }
  return [...suppliers.values()].sort((a, b) => a.name.localeCompare(b.name, "en-AU")).flatMap(({ name: supplier, lines }, index) => {
    const reference = `ST-${sessionId}-${index + 1}`;
    return [
      { sql: "INSERT INTO purchase_orders (reference, supplier, created_from_session_id) VALUES (?, ?, ?)", args: [reference, supplier, sessionId] },
      ...lines.map(({ item, counted, short }) => ({
        sql: `INSERT INTO purchase_order_lines (order_id, item_id, item_name, counted, requested)
          VALUES ((SELECT id FROM purchase_orders WHERE reference = ?), ?, ?, ?, ?)`,
        args: [reference, item.id, item.name, counted, short],
      })),
    ];
  });
}

export async function buildRequestOrders(db: ApplicationDatabase, sessionId: number): Promise<PurchaseOrder[]> {
  return await db.prepare(ORDERS_FOR_SESSION).all(sessionId) as PurchaseOrder[];
}

export async function stageRequestOrders(db: ApplicationDatabase, sessionId: number): Promise<{
  session: StocktakeSession; newlyFinished: boolean; orders: PurchaseOrder[];
} | undefined> {
  const sessionSql = "SELECT * FROM stocktake_sessions WHERE id = ?";
  const finishSql = "UPDATE stocktake_sessions SET status = 'finished', finished_at = ? WHERE id = ? RETURNING *";
  if (db instanceof PostgresDatabase) return db.transaction(async () => {
    let session = await db.prepare(`${sessionSql} FOR NO KEY UPDATE`).get(sessionId) as StocktakeSession | undefined;
    if (!session) return undefined;
    const newlyFinished = session.status === "open";
    if (newlyFinished) {
      session = await db.prepare(finishSql).get(new Date().toISOString(), sessionId) as StocktakeSession;
      for (const { sql, args } of draftStatements(sessionId, await shortfallFor(db, sessionId))) await db.prepare(sql).run(...args);
    }
    return { session, newlyFinished, orders: await buildRequestOrders(db, sessionId) };
  });
  return db.transaction(() => {
    let session = db.prepare(sessionSql).get(sessionId) as StocktakeSession | undefined;
    if (!session) return undefined;
    const newlyFinished = session.status === "open";
    if (newlyFinished) {
      session = db.prepare(finishSql).get(new Date().toISOString(), sessionId) as StocktakeSession;
      const shortages = toShortfall(db.prepare(SHORTFALL_SQL).all(sessionId));
      for (const { sql, args } of draftStatements(sessionId, shortages)) db.prepare(sql).run(...args);
    }
    return { session, newlyFinished, orders: db.prepare(ORDERS_FOR_SESSION).all(sessionId) as PurchaseOrder[] };
  }).immediate();
}
