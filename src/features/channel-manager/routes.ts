// Channel Manager route composition (task T08). Route modules validate input,
// call an operation and translate its result. This file owns the shared
// boundary: authentication and role checks run first (onRequest, before the
// body is parsed), the PostgreSQL availability check runs next, and domain
// errors are mapped once here.

import type { FastifyInstance, FastifyReply, FastifyRequest, onRequestAsyncHookHandler } from "fastify";
import { requireRole, resolveCurrentSession } from "../../auth/index.ts";
import type { CurrentSession, SessionPayload } from "../../auth/index.ts";
import type { ApplicationDatabase, PostgresDatabase } from "../../db/postgres.ts";
import { isChannexUpstreamError, sanitizeUpstreamMessage, type ChannexClient } from "./channex-client.ts";
import { authorizeChannexWebhook, authorizeChannelManagerSync } from "./sync-auth.ts";
import {
  ChannelManagerAccessError,
  ChannelManagerError,
  isChannelManagerAccessError,
  isChannelManagerError,
  toChannelManagerErrorBody,
} from "./errors.ts";
import { requireChannelManagerDatabase } from "./transaction.ts";
import {
  createPropertyIframeToken,
  connectPropertyToChannex,
  listChannelProperties,
  registerPropertyWebhook,
  resyncPropertyAri,
  updatePropertySettings,
} from "./properties.ts";
import { getBookingDetail, listBookings, syncBookingRevisions } from "./bookings.ts";
import {
  createManualBlock,
  deleteManualBlock,
  getPropertyCalendar,
  updateAriDays,
  updateManualBlock,
} from "./calendar.ts";
import { createFrontdeskAccount, listFrontdeskAccounts } from "./accounts.ts";
import type {
  AccountInput,
  ChannelManagerActor,
  ChannelManagerRole,
  ConnectInput,
  PropertySettingsInput,
  WebhookInput,
} from "./types.ts";

export type ChannelManagerRouteOptions = {
  db: ApplicationDatabase;
  channexClient?: ChannexClient;
};

export type ChannelManagerRouteEntry = {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  roles: readonly ChannelManagerRole[];
};

/** Signed-in route table. Machine routes authenticate by secret, not by
 * session, so they are not listed here. */
export const CHANNEL_MANAGER_ROUTES: readonly ChannelManagerRouteEntry[] = [
  { method: "GET", path: "/properties", roles: ["admin", "frontdesk"] },
  { method: "PUT", path: "/properties/:propertyId/settings", roles: ["admin"] },
  { method: "POST", path: "/properties/:propertyId/connect", roles: ["admin"] },
  { method: "POST", path: "/properties/:propertyId/webhook", roles: ["admin"] },
  { method: "POST", path: "/properties/:propertyId/iframe-token", roles: ["admin"] },
  { method: "POST", path: "/properties/:propertyId/resync", roles: ["admin"] },
  { method: "GET", path: "/bookings", roles: ["admin", "frontdesk"] },
  { method: "GET", path: "/bookings/:bookingId", roles: ["admin", "frontdesk"] },
  { method: "POST", path: "/bookings/sync", roles: ["admin", "frontdesk"] },
  { method: "GET", path: "/calendar", roles: ["admin", "frontdesk"] },
  { method: "POST", path: "/blocks", roles: ["admin", "frontdesk"] },
  { method: "PUT", path: "/blocks/:blockId", roles: ["admin", "frontdesk"] },
  { method: "DELETE", path: "/blocks/:blockId", roles: ["admin", "frontdesk"] },
  { method: "PUT", path: "/ari", roles: ["admin", "frontdesk"] },
  { method: "GET", path: "/accounts", roles: ["admin"] },
  { method: "POST", path: "/accounts", roles: ["admin"] },
];

/** Route hook: resolves the signed-in identity (or the injected database
 * identity), then refuses a role the route does not allow. It runs at
 * onRequest time, before Fastify parses the body, so a wrong role gets 403
 * even when the body is malformed. */
export function channelManagerGuard(...roles: readonly ChannelManagerRole[]): onRequestAsyncHookHandler {
  return requireRole(...roles);
}

/** Builds the web actor from the session identity. A bare session payload
 * (standalone fixtures) is resolved against the database row for its
 * username. */
export async function channelManagerActorFromSession(
  session: CurrentSession | SessionPayload,
  db?: ApplicationDatabase,
): Promise<ChannelManagerActor> {
  if ("username" in session) {
    return { userId: session.user_id, username: session.username, role: session.role, via: "web" };
  }
  if (!db) throw new ChannelManagerAccessError(["admin", "frontdesk"]);
  const current = await resolveCurrentSession(db, session);
  if (!current) throw new ChannelManagerAccessError(["admin", "frontdesk"]);
  return { userId: current.user_id, username: current.username, role: current.role, via: "web" };
}

/** Writes the contract response for a Channel Manager failure. Returns false
 * for an unrelated error, which the route must rethrow. */
export async function replyChannelManagerError(reply: FastifyReply, error: unknown): Promise<boolean> {
  if (isChannelManagerAccessError(error)) {
    await reply.code(403).send({ error: "Forbidden" });
    return true;
  }
  if (isChannelManagerError(error)) {
    await reply.code(error.status).send(toChannelManagerErrorBody(error));
    return true;
  }
  if (isChannexUpstreamError(error)) {
    await reply.code(502).send({
      error: "Channex did not accept the request.",
      code: "channex_upstream_error",
      detail: sanitizeUpstreamMessage(error),
    });
    return true;
  }
  return false;
}

/** Common route body: keep the resolved identity, refuse a non-PostgreSQL
 * database with 503, then run the operation. The caller still owns
 * validation and any custom success status. */
export function channelManagerHandler<T>(
  options: ChannelManagerRouteOptions,
  work: (database: PostgresDatabase, actor: ChannelManagerActor, request: FastifyRequest) => Promise<T>,
  successStatus = 200,
) {
  return async function handler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = request.session;
    if (!session) {
      await reply.code(401).send({ error: "Unauthorized" });
      return;
    }
    try {
      const database = requireChannelManagerDatabase(options.db);
      const actor = await channelManagerActorFromSession(session, database);
      const result = await work(database, actor, request);
      await reply.code(successStatus).send(result);
    } catch (error) {
      if (!await replyChannelManagerError(reply, error)) throw error;
    }
  };
}

/** Path ids arrive as strings; the operation's own validation answers 400
 * invalid_input for a bad id. */
function pathId(request: FastifyRequest, param: string): number {
  const params = request.params as Record<string, string | undefined>;
  return Number(params[param]);
}

/** Runs the booking revision sync for a machine-to-machine caller with the
 * system actor. The database availability check runs first. */
async function runChannelManagerSync(
  db: ApplicationDatabase,
  client: ChannexClient,
  via: "webhook" | "cron",
): Promise<unknown> {
  const database = requireChannelManagerDatabase(db);
  const actor: ChannelManagerActor = { userId: null, username: "system", role: "system", via };
  return syncBookingRevisions(database, client, actor, {});
}

export default async function channelManagerRoutes(app: FastifyInstance, opts: ChannelManagerRouteOptions): Promise<void> {
  const client = opts.channexClient ?? null;
  await app.register(async (scope) => {
    scope.get(
      "/properties",
      { onRequest: channelManagerGuard("admin", "frontdesk") },
      channelManagerHandler(opts, async (db, actor) => listChannelProperties(db, actor)),
    );

    scope.put(
      "/properties/:propertyId/settings",
      { onRequest: channelManagerGuard("admin") },
      channelManagerHandler(opts, async (db, actor, request) =>
        updatePropertySettings(db, pathId(request, "propertyId"), request.body as PropertySettingsInput, actor)),
    );

    scope.post(
      "/properties/:propertyId/connect",
      { onRequest: channelManagerGuard("admin") },
      channelManagerHandler(opts, async (db, actor, request) =>
        connectPropertyToChannex(db, client, pathId(request, "propertyId"), request.body as ConnectInput, actor, {
          CHANNEX_WEBHOOK_SECRET: process.env.CHANNEX_WEBHOOK_SECRET,
        })),
    );

    scope.post(
      "/properties/:propertyId/webhook",
      { onRequest: channelManagerGuard("admin") },
      channelManagerHandler(opts, async (db, actor, request) => {
        const secret = process.env.CHANNEX_WEBHOOK_SECRET;
        if (!secret) throw new ChannelManagerError("channex_unconfigured");
        return registerPropertyWebhook(db, client, pathId(request, "propertyId"), request.body as WebhookInput, actor, secret);
      }),
    );

    scope.post(
      "/properties/:propertyId/iframe-token",
      { onRequest: channelManagerGuard("admin") },
      channelManagerHandler(opts, async (db, actor, request) =>
        createPropertyIframeToken(db, client, pathId(request, "propertyId"), actor)),
    );

    scope.post(
      "/properties/:propertyId/resync",
      { onRequest: channelManagerGuard("admin") },
      channelManagerHandler(opts, async (db, actor, request) =>
        resyncPropertyAri(db, client, pathId(request, "propertyId"), actor)),
    );

    scope.get(
      "/bookings",
      { onRequest: channelManagerGuard("admin", "frontdesk") },
      channelManagerHandler(opts, async (db, actor, request) => listBookings(db, request.query, actor)),
    );

    scope.get(
      "/bookings/:bookingId",
      { onRequest: channelManagerGuard("admin", "frontdesk") },
      channelManagerHandler(opts, async (db, actor, request) => getBookingDetail(db, pathId(request, "bookingId"), actor)),
    );

    scope.post(
      "/bookings/sync",
      { onRequest: channelManagerGuard("admin", "frontdesk") },
      channelManagerHandler(opts, async (db, actor) => {
        if (!client) throw new ChannelManagerError("channex_unconfigured");
        return syncBookingRevisions(db, client, actor, {});
      }),
    );

    scope.get(
      "/calendar",
      { onRequest: channelManagerGuard("admin", "frontdesk") },
      channelManagerHandler(opts, async (db, actor, request) => getPropertyCalendar(db, request.query, actor)),
    );

    scope.post(
      "/blocks",
      { onRequest: channelManagerGuard("admin", "frontdesk") },
      channelManagerHandler(opts, async (db, actor, request) => createManualBlock(db, client, request.body, actor), 201),
    );

    scope.put(
      "/blocks/:blockId",
      { onRequest: channelManagerGuard("admin", "frontdesk") },
      channelManagerHandler(opts, async (db, actor, request) =>
        updateManualBlock(db, client, pathId(request, "blockId"), request.body, actor)),
    );

    scope.delete(
      "/blocks/:blockId",
      { onRequest: channelManagerGuard("admin", "frontdesk") },
      channelManagerHandler(opts, async (db, actor, request) => deleteManualBlock(db, client, pathId(request, "blockId"), actor)),
    );

    scope.put(
      "/ari",
      { onRequest: channelManagerGuard("admin", "frontdesk") },
      channelManagerHandler(opts, async (db, actor, request) => updateAriDays(db, client, request.body, actor)),
    );

    scope.get(
      "/accounts",
      { onRequest: channelManagerGuard("admin") },
      channelManagerHandler(opts, async (db, actor) => listFrontdeskAccounts(db, actor)),
    );

    scope.post(
      "/accounts",
      { onRequest: channelManagerGuard("admin") },
      channelManagerHandler(opts, async (db, actor, request) => createFrontdeskAccount(db, request.body as AccountInput, actor), 201),
    );
  }, { prefix: "/api/channel-manager" });

  // Channex webhook: secret-authenticated, system actor, no session.
  app.post("/api/webhooks/channex", async (request, reply) => {
    const secret = process.env.CHANNEX_WEBHOOK_SECRET;
    if (!secret) {
      return reply.code(503).send({ error: "Channex webhook secret is not configured." });
    }
    if (!authorizeChannexWebhook(request.headers, secret)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const client = opts.channexClient ?? null;
    if (!client) {
      return reply.code(503).send({ error: "Channex is not configured.", code: "channex_unconfigured" });
    }
    try {
      const result = await runChannelManagerSync(opts.db, client, "webhook");
      return reply.code(200).send(result);
    } catch (error) {
      if (!await replyChannelManagerError(reply, error)) throw error;
    }
  });

  // Internal cron sync: scoped HMAC, never a bearer token.
  app.post("/api/internal/channel-manager/sync", async (request, reply) => {
    const secret = process.env.CRON_SECRET;
    if (!secret) {
      return reply.code(503).send({ error: "Cron secret is not configured." });
    }
    if (!authorizeChannelManagerSync(request.headers, secret)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const client = opts.channexClient ?? null;
    if (!client) {
      return reply.code(503).send({ error: "Channex is not configured.", code: "channex_unconfigured" });
    }
    try {
      const result = await runChannelManagerSync(opts.db, client, "cron");
      return reply.code(200).send(result);
    } catch (error) {
      if (!await replyChannelManagerError(reply, error)) throw error;
    }
  });
}
