// Stocktake route composition (task T06). Route modules validate input, call
// an operation and translate its result. This file owns the shared boundary:
// authentication and role checks run first, the PostgreSQL availability check
// runs second, and image bodies use a route-local four-megabyte limit.

import type { FastifyInstance, FastifyReply, FastifyRequest, onRequestAsyncHookHandler } from "fastify";
import { requireRole } from "../../auth/index.ts";
import type { CurrentSession, SessionPayload } from "../../auth/index.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import accountRoutes from "./account-routes.ts";
import catalogueRoutes from "./catalogue-routes.ts";
import countRoutes from "./count-routes.ts";
import { isStocktakeAccessError, isStocktakeError, toStocktakeErrorBody } from "./errors.ts";
import imageRoutes from "./image-routes.ts";
import purgeRoutes from "./purge-routes.ts";
import requestRoutes from "./request-routes.ts";
import { requireStocktakeDatabase } from "./transaction.ts";
import type { StocktakeActor, StocktakeRole, StocktakeRouteOptions } from "./types.ts";

export const STOCKTAKE_PREFIX = "/api/stocktake";
export const STOCKTAKE_INTERNAL_PREFIX = "/api/internal/stocktake";

/** Vercel caps a request body at 4.5 MB; the server accepts at most 4 MB
 * (design §8). */
export const IMAGE_BODY_LIMIT = 4 * 1024 * 1024;

/** Route-local body limit for an image upload. */
export const IMAGE_UPLOAD_ROUTE_OPTIONS = { bodyLimit: IMAGE_BODY_LIMIT } as const;

/** Route hook: resolves the signed-in identity (or the injected database
 * identity), then refuses a role the route does not allow. It runs at
 * onRequest time, before Fastify parses the body, so a wrong role gets 403
 * even when the body is malformed. */
export function stocktakeGuard(...roles: readonly StocktakeRole[]): onRequestAsyncHookHandler {
  return requireRole(...roles);
}

export function stocktakeActorFromSession(session: CurrentSession | SessionPayload): StocktakeActor {
  return { userId: session.user_id, role: session.role, via: "web" };
}

/** Writes the contract response for a Stocktake failure. Returns false for an
 * unrelated error, which the route must rethrow. */
export async function replyStocktakeError(reply: FastifyReply, error: unknown): Promise<boolean> {
  if (isStocktakeAccessError(error)) {
    await reply.code(403).send({ error: "Forbidden" });
    return true;
  }
  if (isStocktakeError(error)) {
    await reply.code(error.status).send(toStocktakeErrorBody(error));
    return true;
  }
  return false;
}

/** Common route body: keep the resolved identity, refuse SQLite with 503 after
 * authentication and run the operation. The caller still owns validation and
 * any custom success status. */
export function stocktakeHandler<T>(
  options: StocktakeRouteOptions,
  work: (database: PostgresDatabase, actor: StocktakeActor, request: FastifyRequest) => Promise<T>,
  successStatus = 200,
) {
  return async function handler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = request.session;
    if (!session) {
      await reply.code(401).send({ error: "Unauthorized" });
      return;
    }
    try {
      const database = requireStocktakeDatabase(options.db);
      const result = await work(database, stocktakeActorFromSession(session), request);
      await reply.code(successStatus).send(result);
    } catch (error) {
      if (!await replyStocktakeError(reply, error)) throw error;
    }
  };
}

/** Registers `image/jpeg` as a raw buffer within the Stocktake plugin only.
 * Non-image routes keep Fastify's JSON handling and default limit. */
export function registerStocktakeImageParser(app: FastifyInstance): void {
  app.addContentTypeParser(
    "image/jpeg",
    { parseAs: "buffer", bodyLimit: IMAGE_BODY_LIMIT },
    (_request, body, done) => done(null, body),
  );
}

export default async function stocktakeRoutes(app: FastifyInstance, opts: StocktakeRouteOptions): Promise<void> {
  registerStocktakeImageParser(app);
  await app.register(async (scope) => {
    await scope.register(catalogueRoutes, opts);
    await scope.register(accountRoutes, opts);
    await scope.register(countRoutes, opts);
    await scope.register(requestRoutes, opts);
    await scope.register(imageRoutes, opts);
  }, { prefix: STOCKTAKE_PREFIX });
  await app.register(purgeRoutes, opts);
}
