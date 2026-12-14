import type { FastifyInstance } from "fastify";
import * as z from "zod";
import { createAccount, listAccounts } from "./accounts.ts";
import { invalidInputError } from "./errors.ts";
import { stocktakeGuard, stocktakeHandler } from "./routes.ts";
import {
  accountInputSchema,
  type StocktakeRouteDefinition,
  type StocktakeRouteOptions,
} from "./types.ts";

/** Stocktake account paths owned by this module (contracts.md §1). T09 adds
 * the handlers. */
export const STOCKTAKE_ACCOUNT_ROUTES: readonly StocktakeRouteDefinition[] = [
  { method: "GET", path: "/accounts", roles: ["admin"] },
  { method: "POST", path: "/accounts", roles: ["admin"] },
];

function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidInputError(result.error.issues);
  return result.data;
}

export default async function accountRoutes(app: FastifyInstance, opts: StocktakeRouteOptions): Promise<void> {
  app.get(
    "/accounts",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(opts, async (database, actor) => listAccounts(database, actor)),
  );

  app.post(
    "/accounts",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler(
      opts,
      async (database, actor, request) => createAccount(database, parseBody(accountInputSchema, request.body), actor),
      201,
    ),
  );
}
