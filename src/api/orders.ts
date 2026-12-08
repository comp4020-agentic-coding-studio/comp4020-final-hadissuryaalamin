import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorLabel, audit, type Outcome } from "../audit.ts";
import { requireRole } from "../auth/index.ts";
import type { ApplicationDatabase } from "../db/postgres.ts";
import { broadcast } from "../realtime/broadcast.ts";
import { listOrdersWithTotals, orderWithTotals, recordDelivery, type DeliveryLineInput } from "../stock/deliveries.ts";
import { editOrder, isOrderLineQuantity, ORDER_STATUSES, type OrderedQuantity } from "../stock/orders.ts";
import { cancelRequest, RECOUNT_REPLY, requestAuditDetail, sendRequest } from "../stock/slack-request.ts";
import { fileReport, LinenReportError, listReports } from "../stock/soiled-linen.ts";
import { requireTool } from "./tools.ts";

const REQUEST_ERROR_STATUS = { "not-found": 404, "wrong-status": 409, "empty-order": 409, busy: 409, slack: 502 };
const ORDER_NUMBER_ERROR = "That is not a valid order number.";

const validId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function hasLineId(value: unknown): value is { order_line_id: number } {
  return typeof value === "object" && value !== null && "order_line_id" in value && validId(value.order_line_id);
}

function isOrderedLine(value: unknown): value is OrderedQuantity {
  return hasLineId(value) && "ordered" in value && isOrderLineQuantity(value.ordered, 0);
}

function isDeliveryLine(value: unknown): value is DeliveryLineInput {
  return hasLineId(value) && "quantity" in value && isOrderLineQuantity(value.quantity, 1);
}

export default async function orderRoutes(app: FastifyInstance, { db }: { db: ApplicationDatabase }): Promise<void> {
  const toolOnly = { preHandler: requireTool(db, "stocktake-delivery") };
  const adminInTool = { preHandler: [toolOnly.preHandler, requireRole("admin")] };
  const log = async (request: FastifyRequest, action: string, outcome: Outcome, detail: string) =>
    audit({ ...await actorLabel(db, request.session!.user_id), via: "web", action, outcome, detail });

  const refuse = async (request: FastifyRequest, reply: FastifyReply, action: string, status: number, error: string) => {
    await log(request, action, "refused", error);
    return reply.code(status).send({ error });
  };

  app.get<{ Querystring: { status?: unknown } }>("/api/orders", toolOnly, async (request, reply) => {
    const status = ORDER_STATUSES.find((candidate) => candidate === request.query.status);
    if (request.query.status !== undefined && !status) return reply.code(400).send({ error: "Choose a valid order status." });
    return reply.send({ orders: await listOrdersWithTotals(db, status) });
  });

  app.post<{ Body: { supplier?: unknown } }>("/api/orders", adminInTool, async (request, reply) => {
    const action = "create-stock-order";
    const { supplier = "Unassigned" } = request.body ?? {};
    if (typeof supplier !== "string" || !supplier.trim()) return refuse(request, reply, action, 400, "Enter a supplier name.");
    const { id } = await db.prepare("INSERT INTO purchase_orders (reference, supplier) VALUES (?, ?) RETURNING id")
      .get(`PO-${randomUUID()}`, supplier.trim()) as { id: number };
    await log(request, action, "ok", `order #${id}`);
    broadcast({ type: "stock-order" });
    return reply.code(201).send({ order: await orderWithTotals(db, id) });
  });

  app.get("/api/soiled-linen", toolOnly, async (_request, reply) => reply.send({ reports: await listReports(db) }));

  app.post<{ Body: { arrival_date?: unknown; sheet_type?: unknown; pieces?: unknown; delivery_reference?: unknown; notes?: unknown } }>(
    "/api/soiled-linen", toolOnly, async (request, reply) => {
      const action = "file-soiled-linen-report";
      const { arrival_date, sheet_type, pieces, delivery_reference, notes } = request.body ?? {};
      try {
        const report = await fileReport(db, { reportedBy: request.session!.user_id, arrivalDate: arrival_date, sheetType: sheet_type, pieces,
          deliveryReference: delivery_reference, notes });
        await log(request, action, "ok", `report #${report.id}, ${report.pieces} ${report.sheet_type} sheet(s)`);
        broadcast({ type: "soiled-linen" });
        return reply.code(201).send({ report });
      } catch (error) {
        if (!(error instanceof LinenReportError)) throw error;
        return refuse(request, reply, action, 400, error.message);
      }
    });

  app.post<{ Params: { id: string } }>("/api/orders/:id/request", toolOnly, async (request, reply) => {
    const id = Number(request.params.id);
    const action = "send-stock-request";
    if (!validId(id)) return refuse(request, reply, action, 400, ORDER_NUMBER_ERROR);
    const result = await sendRequest(db, id, request.session!.user_id);
    await log(request, action, result.ok ? "ok" : "refused", requestAuditDetail(id, result));
    if (!result.ok) return reply.code(REQUEST_ERROR_STATUS[result.reason]).send({ error: result.error });
    broadcast({ type: "stock-order" });
    return reply.send(result);
  });

  app.patch<{ Params: { id: string }; Body: { status?: unknown; lines?: unknown } }>("/api/orders/:id", adminInTool, async (request, reply) => {
    const id = Number(request.params.id);
    const { status, lines = [] } = request.body ?? {};
    const action = status === "cancelled" ? "cancel-stock-order" : status === "placed" ? "place-stock-order" : "edit-stock-order";
    if (!validId(id)) return refuse(request, reply, action, 400, ORDER_NUMBER_ERROR);
    if (status !== undefined && status !== "placed" && status !== "cancelled") {
      return refuse(request, reply, action, 400, 'Use status "placed" or "cancelled".');
    }
    if (!Array.isArray(lines) || !lines.every(isOrderedLine) || (!status && !lines.length) || (status === "cancelled" && lines.length)) {
      return refuse(request, reply, action, 400, "Supply valid ordered quantities or change the order status. Cancel an order separately from any edits.");
    }
    if (status === "cancelled") {
      const result = await cancelRequest(db, id, RECOUNT_REPLY);
      if (!result.ok) {
        await log(request, action, "refused", `${requestAuditDetail(id, result)}. ${result.error}`);
        return reply.code(REQUEST_ERROR_STATUS[result.reason]).send({ error: result.error });
      }
    } else {
      const result = await editOrder(db, id, { place: status === "placed", lines, userId: request.session!.user_id });
      if (!result.ok) return refuse(request, reply, action, result.status, result.error);
    }
    await log(request, action, "ok", `order #${id}`);
    broadcast({ type: "stock-order" });
    return reply.send({ order: await orderWithTotals(db, id) });
  });

  app.post<{ Params: { id: string }; Body: { notes?: unknown; lines?: unknown } }>("/api/orders/:id/deliveries", toolOnly, async (request, reply) => {
    const id = Number(request.params.id);
    const { notes, lines } = request.body ?? {};
    const action = "record-stock-delivery";
    if (!validId(id)) return refuse(request, reply, action, 400, ORDER_NUMBER_ERROR);
    if ((notes != null && typeof notes !== "string") || !Array.isArray(lines) || !lines.length || !lines.every(isDeliveryLine)) {
      return refuse(request, reply, action, 400, "Supply a positive whole quantity for each delivered line and use text for notes.");
    }
    const result = await recordDelivery(db, id, { receivedBy: request.session!.user_id, notes, lines });
    if (!result.ok) {
      switch (result.reason) {
        case "not-found": return refuse(request, reply, action, 404, "That order does not exist.");
        case "not-open": return refuse(request, reply, action, 409, "Only a placed order can receive a delivery.");
        case "invalid-lines": return refuse(request, reply, action, 400, "Supply each delivered line from this order only once.");
        case "over-receive": return refuse(request, reply, action, 409, `Only ${result.line.outstanding} outstanding for ${result.line.item_name}.`);
      }
    }
    await log(request, action, "ok", `delivery #${result.delivery.id} on order #${id}`);
    broadcast({ type: "stock-order" });
    return reply.code(201).send({ delivery: result.delivery, order: await orderWithTotals(db, id) });
  });
}
