import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { StocktakeError } from "./errors.ts";
import { readImage } from "./images.ts";
import {
  replyStocktakeError,
  stocktakeActorFromSession,
  stocktakeGuard,
} from "./routes.ts";
import { requireStocktakeDatabase } from "./transaction.ts";
import type { StocktakeRouteDefinition, StocktakeRouteOptions } from "./types.ts";

/** Image read path owned by this module (contracts.md §1). */
export const STOCKTAKE_IMAGE_ROUTES: readonly StocktakeRouteDefinition[] = [
  { method: "GET", path: "/images/:id", roles: ["admin", "storekeeper", "purchasing"] },
];

function idFrom(request: FastifyRequest): number {
  const id = Number((request.params as { id?: string }).id);
  if (!Number.isSafeInteger(id) || id < 1) throw new StocktakeError("not_found");
  return id;
}

function etagMatches(header: string | string[] | undefined, etag: string | null): boolean {
  if (etag === null || header === undefined) return false;
  const values = Array.isArray(header) ? header : [header];
  return values.some((value) => value.split(",").some((part) => part.trim() === etag));
}

export default async function imageRoutes(app: FastifyInstance, opts: StocktakeRouteOptions): Promise<void> {
  app.get(
    "/images/:id",
    { onRequest: stocktakeGuard("admin", "storekeeper", "purchasing") },
    async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const session = request.session;
      if (!session) {
        await reply.code(401).send({ error: "Unauthorized" });
        return;
      }
      try {
        const database = requireStocktakeDatabase(opts.db);
        // Access and usability are checked before any ETag comparison, so a
        // cached item image cannot receive 304 after replacement or removal.
        const image = await readImage(
          database,
          opts.imageStorage,
          idFrom(request),
          stocktakeActorFromSession(session),
        );
        reply.header("cache-control", image.cacheControl);
        reply.type(image.contentType);
        if (image.etag !== null) {
          reply.header("etag", image.etag);
          if (etagMatches(request.headers["if-none-match"], image.etag)) {
            await reply.code(304).send();
            return;
          }
        }
        await reply.send(image.bytes);
      } catch (error) {
        if (!await replyStocktakeError(reply, error)) throw error;
      }
    },
  );
}
