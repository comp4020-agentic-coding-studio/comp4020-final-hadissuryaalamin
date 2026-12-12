import type { FastifyInstance } from "fastify";
import type { StocktakeRouteOptions } from "./types.ts";

/** The internal route is outside `/api/stocktake` and authenticates the
 * scheduler signature rather than a user session (contracts.md §3.4). T14
 * fills the handler and its signature check. */
export const STOCKTAKE_PURGE_ROUTES = [
  { method: "POST" as const, path: "/api/internal/stocktake/purge", auth: "scheduler" as const },
];

export default async function purgeRoutes(_app: FastifyInstance, _opts: StocktakeRouteOptions): Promise<void> {
  // Filled by T14.
}
