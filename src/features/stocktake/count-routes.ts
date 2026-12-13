import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as z from "zod";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { addLine, confirmLine, discardCount, getCount, listToday, saveLine, startCount, submitCount } from "./counts.ts";
import { countListQuerySchema, listCounts } from "./queries.ts";
import { invalidInputError, StocktakeError } from "./errors.ts";
import {
  registerImageUploadErrorHandler,
  removeCountPhoto,
  uploadCountPhoto,
} from "./images.ts";
import {
  IMAGE_UPLOAD_ROUTE_OPTIONS,
  replyStocktakeError,
  stocktakeActorFromSession,
  stocktakeGuard,
  stocktakeHandler,
} from "./routes.ts";
import { requireStocktakeDatabase } from "./transaction.ts";
import {
  addLineInputSchema,
  areaSchema,
  lineConfirmInputSchema,
  lineSaveInputSchema,
  type Area,
  type StocktakeActor,
  type StocktakeRouteDefinition,
  type StocktakeRouteOptions,
} from "./types.ts";

/** Counting paths owned by this module (contracts.md §1). T11 fills the draft
 * handlers; T13, T16 and T20 add photos, submission and history. */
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

function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidInputError(result.error.issues);
  return result.data;
}

function parseQuery<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidInputError(result.error.issues);
  return result.data;
}

function idFrom(request: FastifyRequest, name = "id"): number {
  const id = Number((request.params as Record<string, string | undefined>)[name]);
  if (!Number.isSafeInteger(id) || id < 1) throw new StocktakeError("not_found");
  return id;
}

function areaFrom(request: FastifyRequest): Area {
  const value = (request.query as { area?: unknown }).area;
  const result = areaSchema.safeParse(value);
  if (!result.success) {
    throw invalidInputError([{ path: ["area"], message: "Choose a count area." }]);
  }
  return result.data;
}

/** The same common boundary as `stocktakeHandler`, but the success status
 * depends on whether the operation created a row (contracts.md §8: creating
 * returns 201, an already-open count or line returns 200). */
function dynamicHandler<T>(
  options: StocktakeRouteOptions,
  work: (
    database: PostgresDatabase,
    actor: StocktakeActor,
    request: FastifyRequest,
  ) => Promise<{ result: T; status: number }>,
) {
  return async function handler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = request.session;
    if (!session) {
      await reply.code(401).send({ error: "Unauthorized" });
      return;
    }
    try {
      const database = requireStocktakeDatabase(options.db);
      const outcome = await work(database, stocktakeActorFromSession(session), request);
      await reply.code(outcome.status).send(outcome.result);
    } catch (error) {
      if (!await replyStocktakeError(reply, error)) throw error;
    }
  };
}

export default async function countRoutes(app: FastifyInstance, opts: StocktakeRouteOptions): Promise<void> {
  registerImageUploadErrorHandler(app);

  app.get(
    "/today",
    { onRequest: stocktakeGuard("storekeeper") },
    stocktakeHandler(opts, async (database, actor) => listToday(database, actor)),
  );

  app.post(
    "/counts",
    { onRequest: stocktakeGuard("storekeeper") },
    dynamicHandler(opts, async (database, actor) => {
      const outcome = await startCount(database, actor);
      return { result: outcome.count, status: outcome.created ? 201 : 200 };
    }),
  );

  app.get(
    "/counts",
    { onRequest: stocktakeGuard("admin", "storekeeper", "purchasing") },
    stocktakeHandler(opts, async (database, actor, request) =>
      listCounts(database, parseQuery(countListQuerySchema, request.query), actor)),
  );

  app.get(
    "/counts/:id",
    { onRequest: stocktakeGuard("admin", "storekeeper", "purchasing") },
    stocktakeHandler(opts, async (database, actor, request) => getCount(database, idFrom(request), actor)),
  );

  app.put(
    "/counts/:id/lines/:itemId",
    { onRequest: stocktakeGuard("storekeeper") },
    stocktakeHandler(opts, async (database, actor, request) =>
      saveLine(
        database,
        idFrom(request),
        idFrom(request, "itemId"),
        parseBody(lineSaveInputSchema, request.body),
        actor,
      )),
  );

  app.post(
    "/counts/:id/lines/:itemId/confirm",
    { onRequest: stocktakeGuard("storekeeper") },
    stocktakeHandler(opts, async (database, actor, request) =>
      confirmLine(
        database,
        idFrom(request),
        idFrom(request, "itemId"),
        parseBody(lineConfirmInputSchema, request.body),
        actor,
      )),
  );

  app.post(
    "/counts/:id/lines",
    { onRequest: stocktakeGuard("storekeeper") },
    dynamicHandler(opts, async (database, actor, request) => {
      const outcome = await addLine(database, idFrom(request), parseBody(addLineInputSchema, request.body), actor);
      return { result: { line: outcome.line }, status: outcome.created ? 201 : 200 };
    }),
  );

  app.post(
    "/counts/:id/photos",
    { onRequest: stocktakeGuard("storekeeper"), ...IMAGE_UPLOAD_ROUTE_OPTIONS },
    stocktakeHandler(opts, async (database, actor, request) =>
      uploadCountPhoto(database, opts.imageStorage, idFrom(request), areaFrom(request), request.body as Buffer, actor), 201),
  );

  app.delete(
    "/counts/:id/photos/:imageId",
    { onRequest: stocktakeGuard("storekeeper") },
    stocktakeHandler(opts, async (database, actor, request) =>
      removeCountPhoto(database, idFrom(request), idFrom(request, "imageId"), actor)),
  );

  app.post(
    "/counts/:id/discard",
    { onRequest: stocktakeGuard("storekeeper") },
    stocktakeHandler(opts, async (database, actor, request) =>
      discardCount(database, idFrom(request), actor)),
  );
  app.post(
    "/counts/:id/submit",
    { onRequest: stocktakeGuard("storekeeper") },
    stocktakeHandler(opts, async (database, actor, request) =>
      submitCount(database, idFrom(request), actor)),
  );
}
