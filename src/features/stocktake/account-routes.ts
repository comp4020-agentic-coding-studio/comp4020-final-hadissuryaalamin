import type { FastifyInstance } from "fastify";
import type { StocktakeRouteDefinition, StocktakeRouteOptions } from "./types.ts";

/** Stocktake account paths owned by this module (contracts.md §1). T09 adds
 * the handlers. */
export const STOCKTAKE_ACCOUNT_ROUTES: readonly StocktakeRouteDefinition[] = [
  { method: "GET", path: "/accounts", roles: ["admin"] },
  { method: "POST", path: "/accounts", roles: ["admin"] },
];

export default async function accountRoutes(_app: FastifyInstance, _opts: StocktakeRouteOptions): Promise<void> {
  // Filled by T09.
}
