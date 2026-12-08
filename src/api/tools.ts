import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorLabel, audit, type Outcome } from "../audit.ts";
import { requireAuth, requireRole } from "../auth/index.ts";
import type { ApplicationDatabase } from "../db/postgres.ts";
import { broadcast } from "../realtime/broadcast.ts";
import { grantsFor, grantTool, hasToolAccess, revokeTool } from "../tools/access.ts";
import { TOOLS, toolsFor } from "../tools/registry.ts";

/** Tool role stored with a grant. Only tools that are opened by grant appear here. */
export const GRANTABLE_TOOLS: Readonly<Record<string, string>> = {
  "stocktake-delivery": "sr_buddy",
};

/**
 * Guard for every route of a tool that is opened by grant. Admins pass without
 * a grant; everyone else needs one. It takes `db` because a preHandler has no
 * other way to reach the grants table.
 */
export function requireTool(db: ApplicationDatabase, slug: string) {
  return async function toolGuard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    await requireAuth(request, reply);
    if (reply.sent) return;
    const session = request.session!;
    if (session.role === "admin" || await hasToolAccess(db, session.user_id, slug)) return;
    audit({
      ...await actorLabel(db, session.user_id),
      via: "web",
      action: `${request.method} ${request.routeOptions.url ?? request.url}`,
      outcome: "refused",
      detail: `needs access to ${slug}`,
    });
    await reply.code(403).send({ error: "You have not been given access to this tool. Ask an admin to turn it on for you." });
  };
}

export default async function toolsRoutes(app: FastifyInstance, opts: { db: ApplicationDatabase }): Promise<void> {
  const { db } = opts;
  const log = async (request: FastifyRequest, action: string, outcome: Outcome, detail: string) =>
    audit({ ...await actorLabel(db, request.session!.user_id), via: "web", action, outcome, detail });

  app.get("/api/tools", { preHandler: requireAuth }, async (request, reply) => {
    const { user_id, role } = request.session!;
    let grants: string[] = [];
    try {
      grants = await grantsFor(db, user_id);
    } catch (err) {
      app.log.warn({ err }, "Could not load tool grants for the hub");
    }
    return reply.send({ tools: toolsFor(role, grants) });
  });

  app.put<{ Params: { slug: string }; Body: { user_id?: unknown; granted?: unknown } }>(
    "/api/tools/:slug/access",
    { preHandler: requireRole("admin") },
    async (request, reply) => {
      const { slug } = request.params;
      if (!TOOLS.some((tool) => tool.slug === slug)) {
        return reply.code(404).send({ error: `There is no tool called "${slug}".` });
      }
      const toolRole = GRANTABLE_TOOLS[slug];
      if (!toolRole) {
        return reply.code(400).send({ error: "That tool is open by role, so it has no access to grant." });
      }
      const { user_id: userId, granted } = request.body ?? {};
      if (typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0 || typeof granted !== "boolean") {
        return reply.code(400).send({ error: "Send user_id as a number and granted as true or false." });
      }
      const person = await db.prepare("SELECT username FROM users WHERE id = ?").get(userId) as { username: string } | undefined;
      if (!person) {
        await log(request, "tool-access", "refused", `user ${userId} on ${slug} (no such person)`);
        return reply.code(404).send({ error: "That person no longer exists." });
      }

      if (granted) await grantTool(db, userId, slug, toolRole);
      else await revokeTool(db, userId, slug);
      await log(request, "tool-access", "ok", `${granted ? "granted" : "revoked"} ${slug} (${toolRole}) for ${person.username}`);
      broadcast({ type: "tool-access", payload: { user_id: userId, slug, granted } });
      return reply.send({ granted });
    },
  );
}
