import type { FastifyInstance, FastifyRequest } from "fastify";
import { actorLabel, audit, type Outcome } from "../audit.ts";
import type { ApplicationDatabase } from "../db/postgres.ts";
import { broadcast } from "../realtime/broadcast.ts";
import { sendRequest } from "../stock/slack-request.ts";
import { requireTool } from "./tools.ts";

const REQUEST_ERROR_STATUS = { "not-found": 404, "wrong-status": 409, busy: 409, slack: 502 };

export default async function orderRoutes(app: FastifyInstance, { db }: { db: ApplicationDatabase }): Promise<void> {
  const toolOnly = { preHandler: requireTool(db, "stocktake-delivery") };
  const log = async (request: FastifyRequest, action: string, outcome: Outcome, detail: string) =>
    audit({ ...await actorLabel(db, request.session!.user_id), via: "web", action, outcome, detail });

  app.post<{ Params: { id: string } }>("/api/orders/:id/request", toolOnly, async (request, reply) => {
    const id = Number(request.params.id);
    const action = "send-stock-request";
    if (!Number.isSafeInteger(id) || id <= 0) {
      const error = "That is not a valid order number.";
      await log(request, action, "refused", error);
      return reply.code(400).send({ error });
    }
    const result = await sendRequest(db, id, request.session!.user_id);
    await log(request, action, result.ok ? "ok" : "refused", `order #${id}`);
    if (!result.ok) return reply.code(REQUEST_ERROR_STATUS[result.reason]).send({ error: result.error });
    broadcast({ type: "stock-order" });
    return reply.send(result);
  });
}
