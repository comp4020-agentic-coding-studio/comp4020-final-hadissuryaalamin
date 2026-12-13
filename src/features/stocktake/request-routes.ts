import type { FastifyInstance, FastifyRequest } from "fastify";
import * as z from "zod";
import { invalidInputError, StocktakeError } from "./errors.ts";
import { approveRequest, rejectRequest } from "./requests.ts";
import { stocktakeGuard, stocktakeHandler } from "./routes.ts";
import {
  approveInputSchema,
  rejectInputSchema,
  type StocktakeRouteDefinition,
  type StocktakeRouteOptions,
} from "./types.ts";

/** Request paths owned by this module (contracts.md section 1). T18, T19 and
 * T20 add the remaining handlers. */
export const STOCKTAKE_REQUEST_ROUTES: readonly StocktakeRouteDefinition[] = [
  { method: "GET", path: "/requests", roles: ["admin", "storekeeper", "purchasing"] },
  { method: "GET", path: "/requests/:id", roles: ["admin", "storekeeper", "purchasing"] },
  { method: "POST", path: "/requests/:id/approve", roles: ["purchasing"] },
  { method: "POST", path: "/requests/:id/reject", roles: ["purchasing"] },
  { method: "PUT", path: "/requests/:id/lines/:lineId/confirmed", roles: ["purchasing"] },
  { method: "POST", path: "/requests/:id/lines/:lineId/evidence", roles: ["purchasing"] },
  { method: "POST", path: "/requests/:id/receive", roles: ["storekeeper"] },
];

function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidInputError(result.error.issues);
  return result.data;
}

function idFrom(request: FastifyRequest, name = "id"): number {
  const id = Number((request.params as Record<string, string | undefined>)[name]);
  if (!Number.isSafeInteger(id) || id < 1) throw new StocktakeError("not_found");
  return id;
}

export default async function requestRoutes(app: FastifyInstance, opts: StocktakeRouteOptions): Promise<void> {
  app.post(
    "/requests/:id/approve",
    { onRequest: stocktakeGuard("purchasing") },
    stocktakeHandler(opts, async (database, actor, request) =>
      approveRequest(database, idFrom(request), parseBody(approveInputSchema, request.body ?? {}), actor)),
  );

  app.post(
    "/requests/:id/reject",
    { onRequest: stocktakeGuard("purchasing") },
    stocktakeHandler(opts, async (database, actor, request) =>
      rejectRequest(database, idFrom(request), parseBody(rejectInputSchema, request.body ?? {}), actor)),
  );
}
