import type { FastifyInstance, FastifyRequest } from "fastify";
import { actorLabel, audit, type Outcome } from "../audit.ts";
import { requireRole } from "../auth/index.ts";
import type { ApplicationDatabase } from "../db/postgres.ts";
import { broadcast } from "../realtime/broadcast.ts";
import { createItem, listItems, StockValidationError, updateItem, type ItemInput, type ItemPatch, type StocktakeType } from "../stock/catalogue.ts";
import { scheduledStocktake } from "../stock/schedule.ts";
import { finishSessionAndRequest, openSession, saveCount, startSession, type SaveCountResult } from "../stock/sessions.ts";
import { shortfallFor } from "../stock/shortfall.ts";
import { requestAuditDetail } from "../stock/slack-request.ts";
import { requireTool } from "./tools.ts";

const TOOL = "stocktake-delivery";
const TYPE_ERROR = 'type must be "stock" or "capital_linen".';

function isStocktakeType(value: unknown): value is StocktakeType {
  return value === "stock" || value === "capital_linen";
}

const COUNT_ERRORS: Record<Extract<SaveCountResult, { ok: false }>["reason"], { status: number; error: string }> = {
  "invalid-quantity": { status: 400, error: "Quantity must be a whole number from 0 to 2,147,483,647." },
  "session-not-found": { status: 404, error: "That stocktake session no longer exists." },
  finished: { status: 409, error: "That stocktake session has finished and its counts are frozen." },
  "item-not-found": { status: 404, error: "That item no longer exists." },
  "wrong-type": { status: 400, error: "That item belongs to a different stocktake type." },
};

export default async function stockRoutes(app: FastifyInstance, opts: { db: ApplicationDatabase }): Promise<void> {
  const { db } = opts;
  const toolOnly = { preHandler: requireTool(db, TOOL) };
  const adminInTool = { preHandler: [requireTool(db, TOOL), requireRole("admin")] };
  const log = async (request: FastifyRequest, action: string, outcome: Outcome, detail: string) =>
    audit({ ...await actorLabel(db, request.session!.user_id), via: "web", action, outcome, detail });

  app.get<{ Querystring: { type?: unknown; category?: unknown; include_inactive?: unknown } }>(
    "/api/stock/items", toolOnly, async (request, reply) => {
      const { type, category, include_inactive } = request.query;
      if (type !== undefined && !isStocktakeType(type)) {
        return reply.code(400).send({ error: TYPE_ERROR });
      }
      if (category !== undefined && typeof category !== "string") {
        return reply.code(400).send({ error: "Send just one category filter." });
      }
      const items = await listItems(db, {
        type,
        category: category || undefined,
        includeInactive: include_inactive === "true",
      });
      return reply.send({ items });
    });

  app.post<{ Body: ItemInput }>("/api/stock/items", adminInTool, async (request, reply) => {
    try {
      const item = await createItem(db, request.body);
      await log(request, "create-stock-item", "ok", `item ${item.id} "${item.name}" in ${item.category}`);
      broadcast({ type: "stock-items" });
      return reply.code(201).send(item);
    } catch (error) {
      if (!(error instanceof StockValidationError)) throw error;
      await log(request, "create-stock-item", "refused", error.message);
      return reply.code(400).send({ error: error.message });
    }
  });

  app.patch<{ Params: { id: string }; Body: ItemPatch }>("/api/stock/items/:id", adminInTool, async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return reply.code(400).send({ error: "That is not a valid item number." });
    try {
      const item = await updateItem(db, id, request.body ?? {});
      if (!item) {
        await log(request, "edit-stock-item", "refused", `item ${id} (no such item)`);
        return reply.code(404).send({ error: "That item no longer exists." });
      }
      await log(request, "edit-stock-item", "ok", `item ${id} "${item.name}"`);
      broadcast({ type: "stock-items" });
      return reply.send(item);
    } catch (error) {
      if (!(error instanceof StockValidationError)) throw error;
      await log(request, "edit-stock-item", "refused", `item ${id}: ${error.message}`);
      return reply.code(400).send({ error: error.message });
    }
  });

  app.post<{ Body: { type?: unknown } }>("/api/stock/sessions", toolOnly, async (request, reply) => {
    const { type } = request.body ?? {};
    const action = "start-stock-session";
    if (!isStocktakeType(type)) {
      await log(request, action, "refused", TYPE_ERROR);
      return reply.code(400).send({ error: TYPE_ERROR });
    }
    const { ok, session } = await startSession(db, { type, userId: request.session!.user_id });
    const detail = `${type === "stock" ? "Stock" : "Capital Linen"} session #${session.id}`;
    if (!ok) {
      const error = `${detail} is already open. Continue counting in that session.`;
      await log(request, action, "refused", error);
      return reply.code(409).send({ error, session });
    }
    await log(request, action, "ok", detail);
    broadcast({ type: "stock-session" });
    return reply.code(201).send({ session });
  });

  app.get<{ Querystring: { type?: unknown } }>("/api/stock/sessions/current", toolOnly, async (request, reply) => {
    const { type } = request.query;
    if (!isStocktakeType(type)) return reply.code(400).send({ error: TYPE_ERROR });
    const schedule = scheduledStocktake();
    const session = await openSession(db, type);
    if (!session) return reply.send({ session: null, schedule });
    const counter = session.counted_by === null ? undefined : await db.prepare("SELECT username FROM users WHERE id = ?").get(session.counted_by) as { username: string } | undefined;
    return reply.send({ session: { ...session, counter_name: counter?.username ?? null }, shortfall: await shortfallFor(db, session.id), schedule });
  });

  app.get<{ Querystring: { type?: unknown } }>("/api/stock/shortfall", toolOnly, async (request, reply) => {
    const { type } = request.query;
    if (!isStocktakeType(type)) return reply.code(400).send({ error: TYPE_ERROR });
    const session = await db.prepare(`SELECT id FROM stocktake_sessions WHERE type = ? AND status = 'finished'
      ORDER BY finished_at DESC, id DESC LIMIT 1`).get(type) as { id: number } | undefined;
    return reply.send({ session_id: session?.id ?? null, shortfall: session ? await shortfallFor(db, session.id) : [] });
  });

  app.post<{ Params: { id: string } }>("/api/stock/sessions/:id/finish", toolOnly, async (request, reply) => {
    const action = "finish-stock-session";
    const sessionId = Number(request.params.id);
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0) {
      const error = "That is not a valid stocktake session number.";
      await log(request, action, "refused", error);
      return reply.code(400).send({ error });
    }
    const result = await finishSessionAndRequest(db, sessionId, request.session!.user_id);
    if (!result) {
      const error = "That stocktake session does not exist.";
      await log(request, action, "refused", `session #${sessionId}: ${error}`);
      return reply.code(404).send({ error });
    }
    if (result.newlyFinished) {
      await log(request, action, "ok", `session #${sessionId}, ${result.orders.length} order(s)`);
      for (const sent of result.requests) {
        await log(request, "send-stock-request", sent.ok ? "ok" : "refused", requestAuditDetail(sent.orderId, sent));
      }
      broadcast({ type: "stock-session" });
      if (result.orders.length) broadcast({ type: "stock-order" });
    }
    const message = !result.newlyFinished ? "This stocktake was already finished."
      : !result.orders.length ? "Stocktake finished. Nothing is below par."
        : result.requests.some((sent) => !sent.ok) ? "Stocktake finished. Unsent requests are saved as drafts in Orders."
          : "Stocktake finished. Requests sent to Slack.";
    return reply.send({ ...result, message });
  });

  app.put<{ Params: { id: string }; Body: { item_id?: unknown; quantity?: unknown } }>(
    "/api/stock/sessions/:id/counts", toolOnly, async (request, reply) => {
      const sessionId = Number(request.params.id);
      const { item_id: itemId, quantity } = request.body ?? {};
      const action = "save-stock-count";
      if (!Number.isSafeInteger(sessionId) || sessionId <= 0 || typeof itemId !== "number" || !Number.isSafeInteger(itemId) || itemId <= 0) {
        const error = "Send a valid session number and item_id.";
        await log(request, action, "refused", error);
        return reply.code(400).send({ error });
      }
      const result = await saveCount(db, sessionId, itemId, quantity);
      const detail = `session #${sessionId}, item #${itemId}`;
      if (!result.ok) {
        const { status, error } = COUNT_ERRORS[result.reason];
        await log(request, action, "refused", `${detail}. ${error}`);
        return reply.code(status).send({ error });
      }
      await log(request, action, "ok", `${detail}, quantity ${result.count.quantity}`);
      broadcast({ type: "stock-count" });
      const shortage = (await shortfallFor(db, sessionId)).find(({ item }) => item.id === itemId);
      return reply.send({ count: result.count, shortage: shortage ?? null });
    });
}
