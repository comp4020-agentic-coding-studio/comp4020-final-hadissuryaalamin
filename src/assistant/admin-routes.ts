import type { FastifyInstance } from "fastify";
import { requireRole } from "../auth/index.ts";
import type { ApplicationDatabase } from "../db/postgres.ts";
import { getUsageSummary } from "./usage.ts";

export default async function assistantAdminRoutes(
  app: FastifyInstance,
  { db }: { db: ApplicationDatabase },
): Promise<void> {
  app.get("/api/assistant/usage", { preHandler: requireRole("admin") }, async (_request, reply) => {
    return reply.send(await getUsageSummary(db));
  });
}
