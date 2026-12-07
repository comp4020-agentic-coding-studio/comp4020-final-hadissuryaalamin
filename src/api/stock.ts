import type { FastifyInstance, FastifyRequest } from "fastify";
import { actorLabel, audit, type Outcome } from "../audit.ts";
import { requireRole } from "../auth/index.ts";
import type { ApplicationDatabase } from "../db/postgres.ts";
import { broadcast } from "../realtime/broadcast.ts";
import { createItem, listItems, StockValidationError, updateItem, type ItemInput, type ItemPatch, type StocktakeType } from "../stock/catalogue.ts";
import { requireTool } from "./tools.ts";

const TOOL = "stocktake-delivery";

export default async function stockRoutes(app: FastifyInstance, opts: { db: ApplicationDatabase }): Promise<void> {
  const { db } = opts;
  const toolOnly = { preHandler: requireTool(db, TOOL) };
  const adminInTool = { preHandler: [requireTool(db, TOOL), requireRole("admin")] };
  const log = async (request: FastifyRequest, action: string, outcome: Outcome, detail: string) =>
    audit({ ...await actorLabel(db, request.session!.user_id), via: "web", action, outcome, detail });

  app.get<{ Querystring: { type?: string; category?: string; include_inactive?: string } }>(
    "/api/stock/items", toolOnly, async (request, reply) => {
      const { type, category, include_inactive } = request.query;
      if (type !== undefined && type !== "stock" && type !== "capital_linen") {
        return reply.code(400).send({ error: 'type must be "stock" or "capital_linen".' });
      }
      const items = await listItems(db, {
        type: type as StocktakeType | undefined,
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
}
