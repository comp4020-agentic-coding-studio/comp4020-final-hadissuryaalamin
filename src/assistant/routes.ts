// Web assistant routes. The model and tool-use loop lives in src/assistant/client.ts.

import type { ApplicationDatabase } from "../db/postgres.ts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { buildClearSessionCookieHeader, requireAuth } from "../auth/index.ts";
import { runAssistant, type HistoryTurn } from "./client.ts";
import type { UserRow } from "../db/types.ts";
import { searchManuals } from "../rag/search.ts";
import type { ManualAnswerSource } from "../rag/answers.ts";
import type { ManagedTelemetry } from "./telemetry.ts";
import { BackgroundTasks } from "../background.ts";

const MAX_MESSAGE_LENGTH = 2000;
const MAX_FILE_CONTENT_LENGTH = 262144;
const MAX_HISTORY_TURNS = 20;
const MAX_HISTORY_TURN_LENGTH = 4000;

/** Validates the chat page's on-screen history; returns the last 20 turns, or null if malformed. */
function parseHistory(raw: unknown): HistoryTurn[] | null {
  if (!Array.isArray(raw)) return null;
  const turns: HistoryTurn[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const { role, text } = item as Record<string, unknown>;
    if ((role !== "user" && role !== "assistant") || typeof text !== "string") return null;
    if (text.length > MAX_HISTORY_TURN_LENGTH) return null;
    turns.push({ role, text });
  }
  return turns.slice(-MAX_HISTORY_TURNS);
}

export default async function assistantRoutes(
  app: FastifyInstance,
  opts: { db: ApplicationDatabase; telemetry?: ManagedTelemetry },
): Promise<void> {
  const { db } = opts;
  const authed = { preHandler: [requireAuth, async (request: FastifyRequest, reply: FastifyReply) => {
    const session = request.session!;
    const user = await db.prepare("SELECT role FROM users WHERE id = ?").get(session.user_id) as
      | Pick<UserRow, "role">
      | undefined;
    if (!user) {
      await reply.header("set-cookie", buildClearSessionCookieHeader()).code(401).send({ error: "Unauthorized" });
      return;
    }
    session.role = user.role;
  }] };
  const tasks = new BackgroundTasks();
  if (opts.telemetry) {
    app.addHook("onResponse", async () => {
      try { tasks.run(Promise.resolve().then(() => opts.telemetry!.flush())); }
      catch { /* Vercel lifecycle registration must not change a completed response. */ }
    });
    app.addHook("onClose", async () => { await tasks.close(); });
  }

  // Source inspection uses the same authenticated scope, without a paid answer-model call.
  app.post("/api/assistant/sources", authed, async (request, reply) => {
    const result = await searchManuals({ db, userId: request.session!.user_id, role: request.session!.role,
      ...(opts.telemetry ? { telemetry: opts.telemetry } : {}) },
      request.body as Record<string, unknown> | undefined);
    const status = result.status === "forbidden" ? 403 : result.status === "invalid_input" ? 400 : result.status === "unavailable" ? 503 : 200;
    return reply.code(status).send(result);
  });

  app.post(
    "/api/assistant",
    authed,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = request.body as
        | { message?: string; file?: { name?: string; content?: string }; history?: unknown }
        | undefined;
      const message = body?.message;
      if (typeof message !== "string" || message.trim().length === 0 || message.length > MAX_MESSAGE_LENGTH) {
        return reply.code(400).send({ error: "message is required" });
      }

      const file = body?.file;
      let attachedFile: { name: string; content: string } | undefined;
      if (file !== undefined) {
        if (typeof file.name !== "string" || typeof file.content !== "string") {
          return reply.code(400).send({ error: "file.name and file.content must be strings" });
        }
        if (file.content.length > MAX_FILE_CONTENT_LENGTH) {
          return reply.code(400).send({ error: "file is too large (max 256KB)" });
        }
        attachedFile = { name: file.name, content: file.content };
      }

      let history: HistoryTurn[] | undefined;
      if (body?.history !== undefined) {
        const parsed = parseHistory(body.history);
        if (!parsed) {
          return reply.code(400).send({ error: "history is not valid" });
        }
        history = parsed;
      }

      const { user_id: userId, role } = request.session!;
      // The Assistant keeps its existing Admin/Cleaner surface; T04 extends this
      // check to source inspection. Narrowing here also keeps runAssistant's
      // role type honest after the Stocktake roles were added.
      if (role !== "admin" && role !== "cleaner") {
        return reply.code(403).send({ error: "Forbidden" });
      }

      try {
        let sources: ManualAnswerSource[] = [];
        const text = await runAssistant(message, { db, role, userId, attachedFile,
          ...(opts.telemetry ? { telemetry: opts.telemetry } : {}) }, history,
          (cited) => { sources = cited; });
        return reply.send(sources.length ? { reply: text, sources } : { reply: text });
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        return reply.code(502).send({ error: errorMessage });
      }
    },
  );
}
