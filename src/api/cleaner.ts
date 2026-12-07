import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorLabel, audit } from "../audit.ts";
import { requireAuth } from "../auth/index.ts";
import { claimProperty, releaseProperty, type ClaimFailureReason, type ReleaseFailureReason } from "../claims/index.ts";
import { getLeaderboard, getMyStatus } from "../cleaners/index.ts";
import type { ApplicationDatabase } from "../db/postgres.ts";
import { getPropertiesList, propertyLabel } from "../properties/index.ts";

export default async function cleanerRoutes(app: FastifyInstance, opts: { db: ApplicationDatabase }): Promise<void> {
  const { db } = opts;
  const authed = { preHandler: requireAuth };

  app.get<{ Querystring: { profile?: string } }>("/api/me", authed, async (request, reply) => {
    const userId = request.session!.user_id;
    if (request.query.profile === "1") {
      const profile = await db.prepare(`SELECT u.id AS user_id, u.username, u.role, c.rank
        FROM users u LEFT JOIN cleaners c ON c.user_id = u.id WHERE u.id = ?`).get(userId);
      return profile ? reply.send(profile) : reply.code(401).send({ error: "Sign in to continue." });
    }
    const status = await getMyStatus(db, userId);
    if (!status) {
      return reply.code(404).send({ error: "Not a cleaner" });
    }
    return reply.send(status);
  });

  app.post(
    "/api/picks",
    authed,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const userId = request.session!.user_id;
      const who = await actorLabel(db, userId);
      if (request.session!.role !== "cleaner") {
        audit({ ...who, via: "web", action: "claim", outcome: "refused", detail: "only cleaners can claim" });
        return reply.code(403).send({ error: "Forbidden" });
      }
      const propertyId = (request.body as { property_id?: number } | undefined)?.property_id;
      if (typeof propertyId !== "number" || !Number.isSafeInteger(propertyId) || propertyId < 1) {
        return reply.code(400).send({ error: "property_id is required" });
      }

      const result = await claimProperty(db, userId, propertyId);
      const label = await propertyLabel(db, propertyId);
      audit({
        ...who,
        via: "web",
        action: "claim",
        outcome: result.ok ? "ok" : "refused",
        detail: result.ok ? `${label} into slot ${result.pick.slot}` : `${label} (${result.reason})`,
      });
      if (!result.ok) {
        const status: Record<ClaimFailureReason, number> = {
          forbidden: 403,
          "property-not-found": 404,
          "no-free-slot": 400,
          "already-claimed": 409,
        };
        const message: Record<ClaimFailureReason, string> = {
          forbidden: "Forbidden",
          "property-not-found": "Property not found",
          "no-free-slot": "No free slot",
          "already-claimed": "Property already claimed",
        };
        return reply.code(status[result.reason]).send({ error: message[result.reason] });
      }
      return reply.code(201).send(result.pick);
    },
  );

  app.delete(
    "/api/picks/:id",
    authed,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const userId = request.session!.user_id;
      const id = Number((request.params as { id: string }).id);
      const before = await db.prepare("SELECT property_id FROM picks WHERE id = ?").get(id) as { property_id: number } | undefined;
      const result = await releaseProperty(db, userId, id);
      audit({
        ...await actorLabel(db, userId),
        via: "web",
        action: "release",
        outcome: result.ok ? "ok" : "refused",
        detail: `${before ? await propertyLabel(db, before.property_id) : `pick ${id}`}${result.ok ? "" : ` (${result.reason})`}`,
      });
      if (!result.ok) {
        const status: Record<ReleaseFailureReason, number> = { "not-found": 404, forbidden: 403 };
        const message: Record<ReleaseFailureReason, string> = { "not-found": "Not found", forbidden: "Forbidden" };
        return reply.code(status[result.reason]).send({ error: message[result.reason] });
      }
      return reply.code(204).send();
    },
  );

  app.get("/api/leaderboard", authed, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await getLeaderboard(db));
  });

  app.get("/api/properties", authed, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send(await getPropertiesList(db));
  });
}
