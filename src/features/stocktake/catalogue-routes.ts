import type { FastifyInstance } from "fastify";
import type { StocktakeRouteDefinition, StocktakeRouteOptions } from "./types.ts";

/** Catalogue paths owned by this module (contracts.md §1). T08 adds their
 * handlers; T06 only fixes the composition and access assignment. */
export const STOCKTAKE_CATALOGUE_ROUTES: readonly StocktakeRouteDefinition[] = [
  { method: "GET", path: "/catalogue", roles: ["admin"] },
  { method: "POST", path: "/items", roles: ["admin"] },
  { method: "PUT", path: "/items/:id", roles: ["admin"] },
  { method: "POST", path: "/items/:id/photo", roles: ["admin"] },
  { method: "DELETE", path: "/items/:id/photo", roles: ["admin"] },
  { method: "POST", path: "/suppliers", roles: ["admin"] },
  { method: "PUT", path: "/suppliers/:id", roles: ["admin"] },
  { method: "POST", path: "/categories", roles: ["admin"] },
  { method: "PUT", path: "/categories/:id", roles: ["admin"] },
  { method: "PUT", path: "/settings/high-to", roles: ["admin"] },
];

export default async function catalogueRoutes(_app: FastifyInstance, _opts: StocktakeRouteOptions): Promise<void> {
  // Filled by T08 and T13.
}
