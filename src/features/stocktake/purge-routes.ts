import type { FastifyInstance } from "fastify";
import { StocktakeError } from "./errors.ts";
import { purgeImages } from "./purge.ts";
import { authorizeStocktakePurge } from "./purge-auth.ts";
import { requireStocktakeDatabase } from "./transaction.ts";
import type { StocktakeRouteOptions } from "./types.ts";

/** The internal route is outside `/api/stocktake` and authenticates the
 * scheduler signature rather than a user session (contracts.md §3.4). */
export const STOCKTAKE_PURGE_ROUTES = [
  { method: "POST" as const, path: "/api/internal/stocktake/purge", auth: "scheduler" as const },
];

export default async function purgeRoutes(app: FastifyInstance, opts: StocktakeRouteOptions): Promise<void> {
  app.post("/api/internal/stocktake/purge", async (request, reply) => {
    const secret = process.env.CRON_SECRET;
    if (!secret) {
      return reply.code(503).send({ error: "The scheduler is not configured." });
    }
    if (!authorizeStocktakePurge(request.headers, secret)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    if (!opts.imageStorage) {
      return reply.code(503).send({
        error: "Image storage is not available.",
        code: "image_storage_unavailable",
      });
    }
    try {
      const database = requireStocktakeDatabase(opts.db);
      return reply.send(await purgeImages(database, opts.imageStorage));
    } catch (error) {
      if (error instanceof StocktakeError) {
        return reply.code(error.status).send({ error: error.message, code: error.code });
      }
      throw error;
    }
  });
}
