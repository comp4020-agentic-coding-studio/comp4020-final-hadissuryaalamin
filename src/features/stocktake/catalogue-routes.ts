import type { FastifyInstance, FastifyRequest } from "fastify";
import * as z from "zod";
import {
  createCategory,
  createItem,
  createSupplier,
  listCatalogue,
  setHighTo,
  updateCategory,
  updateItem,
  updateSupplier,
} from "./catalogue.ts";
import { invalidInputError, StocktakeError } from "./errors.ts";
import { registerImageUploadErrorHandler, removeItemPhoto, uploadItemPhoto } from "./images.ts";
import { IMAGE_UPLOAD_ROUTE_OPTIONS, stocktakeGuard, stocktakeHandler } from "./routes.ts";
import {
  categoryInputSchema,
  highToInputSchema,
  itemInputSchema,
  supplierInputSchema,
  type StocktakeRouteDefinition,
  type StocktakeRouteOptions,
} from "./types.ts";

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

function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidInputError(result.error.issues);
  return result.data;
}

function idFrom(request: FastifyRequest): number {
  const id = Number((request.params as { id?: string }).id);
  if (!Number.isSafeInteger(id) || id < 1) throw new StocktakeError("not_found");
  return id;
}

export default async function catalogueRoutes(app: FastifyInstance, opts: StocktakeRouteOptions): Promise<void> {
  registerImageUploadErrorHandler(app);

  app.get(
    "/catalogue",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(opts, async (database, actor) => listCatalogue(database, actor)),
  );

  app.post(
    "/items",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(
      opts,
      async (database, actor, request) => createItem(database, parseBody(itemInputSchema, request.body), actor),
      201,
    ),
  );

  app.put(
    "/items/:id",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(opts, async (database, actor, request) =>
      updateItem(database, idFrom(request), parseBody(itemInputSchema, request.body), actor)),
  );

  app.post(
    "/items/:id/photo",
    { onRequest: stocktakeGuard("admin"), ...IMAGE_UPLOAD_ROUTE_OPTIONS },
    stocktakeHandler(opts, async (database, actor, request) =>
      uploadItemPhoto(database, opts.imageStorage, idFrom(request), request.body as Buffer, actor), 201),
  );

  app.delete(
    "/items/:id/photo",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(opts, async (database, actor, request) =>
      removeItemPhoto(database, idFrom(request), actor)),
  );

  app.post(
    "/suppliers",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(
      opts,
      async (database, actor, request) => createSupplier(database, parseBody(supplierInputSchema, request.body), actor),
      201,
    ),
  );

  app.put(
    "/suppliers/:id",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(opts, async (database, actor, request) =>
      updateSupplier(database, idFrom(request), parseBody(supplierInputSchema, request.body), actor)),
  );

  app.post(
    "/categories",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(
      opts,
      async (database, actor, request) => createCategory(database, parseBody(categoryInputSchema, request.body), actor),
      201,
    ),
  );

  app.put(
    "/categories/:id",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(opts, async (database, actor, request) =>
      updateCategory(database, idFrom(request), parseBody(categoryInputSchema, request.body), actor)),
  );

  app.put(
    "/settings/high-to",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(opts, async (database, actor, request) =>
      setHighTo(database, parseBody(highToInputSchema, request.body), actor)),
  );
}
