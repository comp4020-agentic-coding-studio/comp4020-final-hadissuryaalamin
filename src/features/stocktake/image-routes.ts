import type { FastifyInstance } from "fastify";
import type { StocktakeRouteDefinition, StocktakeRouteOptions } from "./types.ts";

/** Image read path owned by this module (contracts.md §1). T13 adds the
 * handler; it is authenticated like every other Stocktake route. */
export const STOCKTAKE_IMAGE_ROUTES: readonly StocktakeRouteDefinition[] = [
  { method: "GET", path: "/images/:id", roles: ["admin", "storekeeper", "purchasing"] },
];

export default async function imageRoutes(_app: FastifyInstance, _opts: StocktakeRouteOptions): Promise<void> {
  // Filled by T13.
}
