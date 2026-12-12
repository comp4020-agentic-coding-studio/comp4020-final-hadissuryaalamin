import type { FastifyInstance } from "fastify";
import type { StocktakeRouteDefinition, StocktakeRouteOptions } from "./types.ts";

/** Counting paths owned by this module (contracts.md §1). T11, T13, T16 and
 * T20 add the handlers. */
export const STOCKTAKE_COUNT_ROUTES: readonly StocktakeRouteDefinition[] = [
  { method: "GET", path: "/today", roles: ["storekeeper"] },
  { method: "POST", path: "/counts", roles: ["storekeeper"] },
  { method: "GET", path: "/counts", roles: ["admin", "storekeeper", "purchasing"] },
  { method: "GET", path: "/counts/:id", roles: ["admin", "storekeeper", "purchasing"] },
  { method: "PUT", path: "/counts/:id/lines/:itemId", roles: ["storekeeper"] },
  { method: "POST", path: "/counts/:id/lines/:itemId/confirm", roles: ["storekeeper"] },
  { method: "POST", path: "/counts/:id/lines", roles: ["storekeeper"] },
  { method: "POST", path: "/counts/:id/photos", roles: ["storekeeper"] },
  { method: "DELETE", path: "/counts/:id/photos/:imageId", roles: ["storekeeper"] },
  { method: "POST", path: "/counts/:id/submit", roles: ["storekeeper"] },
  { method: "POST", path: "/counts/:id/discard", roles: ["storekeeper"] },
];

export default async function countRoutes(_app: FastifyInstance, _opts: StocktakeRouteOptions): Promise<void> {
  // Filled by T11, T13, T16 and T20.
}
