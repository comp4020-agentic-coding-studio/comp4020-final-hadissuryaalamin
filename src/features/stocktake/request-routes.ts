import type { FastifyInstance } from "fastify";
import type { StocktakeRouteDefinition, StocktakeRouteOptions } from "./types.ts";

/** Request paths owned by this module (contracts.md §1). T17, T18, T19 and
 * T20 add the handlers. */
export const STOCKTAKE_REQUEST_ROUTES: readonly StocktakeRouteDefinition[] = [
  { method: "GET", path: "/requests", roles: ["admin", "storekeeper", "purchasing"] },
  { method: "GET", path: "/requests/:id", roles: ["admin", "storekeeper", "purchasing"] },
  { method: "POST", path: "/requests/:id/approve", roles: ["purchasing"] },
  { method: "POST", path: "/requests/:id/reject", roles: ["purchasing"] },
  { method: "PUT", path: "/requests/:id/lines/:lineId/confirmed", roles: ["purchasing"] },
  { method: "POST", path: "/requests/:id/lines/:lineId/evidence", roles: ["purchasing"] },
  { method: "POST", path: "/requests/:id/receive", roles: ["storekeeper"] },
];

export default async function requestRoutes(_app: FastifyInstance, _opts: StocktakeRouteOptions): Promise<void> {
  // Filled by T17, T18, T19 and T20.
}
