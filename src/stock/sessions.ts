import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { PostgresRepository } from "../db/postgres-repository.ts";
import type { StocktakeType } from "./catalogue.ts";
import { stageRequestOrders } from "./orders.ts";
import { sendRequest } from "./slack-request.ts";

export interface StocktakeSession {
  id: number;
  type: StocktakeType;
  status: "open" | "finished";
  counted_by: number | null;
  started_at: string;
  finished_at: string | null;
}

export interface StockCount {
  id: number;
  session_id: number;
  item_id: number;
  quantity: number;
  counted_at: string;
}

export type OpenStocktakeSession = StocktakeSession & { counts: StockCount[] };

export type StartSessionResult =
  | { ok: true; session: StocktakeSession }
  | { ok: false; reason: "already-open"; session: StocktakeSession };

export type SaveCountResult =
  | { ok: true; count: StockCount }
  | { ok: false; reason: "invalid-quantity" | "session-not-found" | "finished" | "item-not-found" | "wrong-type" };

export async function startSession(db: ApplicationDatabase, { type, userId }: { type: StocktakeType; userId: number }): Promise<StartSessionResult> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).startStockSession(type, userId);
  return db.transaction((): StartSessionResult => {
    const open = db.prepare("SELECT * FROM stocktake_sessions WHERE type = ? AND status = 'open'").get(type) as StocktakeSession | undefined;
    if (open) return { ok: false, reason: "already-open", session: open };
    const session = db.prepare("INSERT INTO stocktake_sessions (type, counted_by) VALUES (?, ?) RETURNING *").get(type, userId) as StocktakeSession;
    return { ok: true, session };
  }).immediate();
}

export async function openSession(db: ApplicationDatabase, type: StocktakeType): Promise<OpenStocktakeSession | undefined> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).getOpenStockSession(type);
  return db.transaction(() => {
    const session = db.prepare("SELECT * FROM stocktake_sessions WHERE type = ? AND status = 'open'").get(type) as StocktakeSession | undefined;
    if (!session) return undefined;
    const counts = db.prepare("SELECT * FROM stock_counts WHERE session_id = ? ORDER BY item_id").all(session.id) as StockCount[];
    return { ...session, counts };
  })();
}

export async function saveCount(db: ApplicationDatabase, sessionId: number, itemId: number, quantity: unknown): Promise<SaveCountResult> {
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 0 || quantity > 2_147_483_647) {
    return { ok: false, reason: "invalid-quantity" };
  }
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).saveStockCount(sessionId, itemId, quantity);
  return db.transaction((): SaveCountResult => {
    const session = db.prepare("SELECT type, status FROM stocktake_sessions WHERE id = ?").get(sessionId) as Pick<StocktakeSession, "type" | "status"> | undefined;
    if (!session) return { ok: false, reason: "session-not-found" };
    if (session.status === "finished") return { ok: false, reason: "finished" };
    const item = db.prepare("SELECT stocktake_type FROM stock_items WHERE id = ?").get(itemId) as { stocktake_type: StocktakeType } | undefined;
    if (!item) return { ok: false, reason: "item-not-found" };
    if (item.stocktake_type !== session.type) return { ok: false, reason: "wrong-type" };
    const count = db.prepare(`INSERT INTO stock_counts (session_id, item_id, quantity) VALUES (?, ?, ?)
      ON CONFLICT (session_id, item_id) DO UPDATE SET quantity = excluded.quantity, counted_at = excluded.counted_at
      RETURNING *`).get(sessionId, itemId, quantity) as StockCount;
    return { ok: true, count };
  }).immediate();
}

export async function finishSession(db: ApplicationDatabase, sessionId: number): Promise<StocktakeSession | undefined> {
  if (db instanceof PostgresDatabase) return new PostgresRepository(db).finishStockSession(sessionId);
  return db.transaction(() => {
    const finished = db.prepare(`UPDATE stocktake_sessions SET status = 'finished',
      finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'open' RETURNING *`).get(sessionId);
    return (finished ?? db.prepare("SELECT * FROM stocktake_sessions WHERE id = ?").get(sessionId)) as StocktakeSession | undefined;
  }).immediate();
}

export async function finishSessionAndRequest(db: ApplicationDatabase, sessionId: number, userId: number) {
  const staged = await stageRequestOrders(db, sessionId, true);
  if (!staged) return undefined;
  const requests = [];
  for (const order of staged.newlyFinished ? staged.orders : []) {
    requests.push({ orderId: order.id, ...await sendRequest(db, order.id, userId) });
  }
  const sent = new Map(requests.flatMap((request) => request.ok ? [[request.orderId, request.order] as const] : []));
  return { ...staged, requests, orders: staged.orders.map((order) => sent.get(order.id) ?? order) };
}
