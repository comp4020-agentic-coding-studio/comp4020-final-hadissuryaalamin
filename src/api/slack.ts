// Slack Events API webhook: epic slack-integration, task 004.
//
// Slack retries any webhook not answered with a 2xx within 3 seconds and an
// LLM call takes longer, so the route verifies and filters, commits an
// encrypted job, then answers 200. Background work is registered with Vercel
// waitUntil; the protected drain endpoint recovers abandoned jobs.
//
// Slack signs the exact raw bytes, so this plugin registers its own
// application/json parser (parseAs: "string") that keeps the raw string and
// parses it itself. Registered without fastify-plugin, so the parser is
// scoped to this plugin and no other route's body parsing changes.
//
// Never log the bot token or message text.

import type { ApplicationDatabase } from "../db/postgres.ts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { BackgroundTasks } from "../background.ts";
import { SlackJobs } from "../slack/jobs.ts";
import { runSlackWorker, type SlackDeps } from "../slack/worker.ts";
import { verifySlackSignature } from "../slack/verify.ts";

export type { SlackDeps } from "../slack/worker.ts";

interface SlackEnvelope {
  type?: string;
  challenge?: string;
  event_id?: string;
  event?: {
    type?: string;
    subtype?: string;
    bot_id?: string;
    channel?: string;
    user?: string;
    text?: string;
    ts?: string;
    thread_ts?: string;
  };
}

export default async function slackRoutes(
  app: FastifyInstance,
  opts: { db: ApplicationDatabase; deps?: SlackDeps },
): Promise<void> {
  const { db } = opts;
  const jobs = new SlackJobs(db);
  const tasks = new BackgroundTasks();
  const work = () => runSlackWorker(db, opts.deps, () => app.log.error("slack job failed; retry queued"));
  app.addHook("onClose", async () => { await tasks.close(); });

  const rawBodies = new WeakMap<FastifyRequest, string>();
  app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
    const raw = body as string;
    rawBodies.set(request, raw);
    try {
      done(null, JSON.parse(raw));
    } catch {
      const err = new Error("invalid JSON body") as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  app.get("/api/internal/slack/drain", async (request, reply) => {
    const secret = process.env.CRON_SECRET;
    if (!secret) return reply.code(503).send({ error: "job runner is not configured" });
    const expected = Buffer.from(`Bearer ${secret}`);
    const actual = Buffer.from(request.headers.authorization ?? "");
    if (actual.length !== expected.length || !timingSafeEqual(actual,expected)) return reply.code(401).send({ error: "unauthorized" });
    return reply.send({ processed: await work() });
  });

  app.post("/api/slack/events", async (request, reply) => {
    const signingSecret = process.env.SLACK_SIGNING_SECRET;
    const channelId = process.env.SLACK_CHANNEL_ID;
    const botToken = process.env.SLACK_BOT_TOKEN;
    const stub = process.env.SLACK_TEST_STUB === "1";
    if (!signingSecret || !channelId || (!botToken && !stub)) {
      return reply.code(503).send({ error: "slack is not configured" });
    }

    const timestamp = request.headers["x-slack-request-timestamp"];
    const signature = request.headers["x-slack-signature"];
    const rawBody = rawBodies.get(request);
    if (
      typeof timestamp !== "string" ||
      typeof signature !== "string" ||
      rawBody === undefined ||
      !verifySlackSignature({ signingSecret, timestamp, signature, rawBody })
    ) {
      return reply.code(401).send({ error: "invalid slack signature" });
    }

    const body = (request.body ?? {}) as SlackEnvelope;
    if (body.type === "url_verification") {
      return reply.send({ challenge: body.challenge });
    }
    if (body.type !== "event_callback") {
      return reply.code(200).send();
    }

    const event = body.event;
    if (
      !event ||
      event.type !== "message" ||
      event.subtype !== undefined ||
      event.bot_id !== undefined ||
      event.channel !== channelId ||
      typeof event.user !== "string" ||
      typeof event.text !== "string" ||
      typeof event.ts !== "string"
    ) {
      return reply.code(200).send();
    }

    if (typeof body.event_id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(body.event_id)) {
      return reply.code(400).send({ error: "event_id is required" });
    }
    if (event.thread_ts !== undefined && typeof event.thread_ts !== "string") {
      return reply.code(400).send({ error: "thread_ts must be a string" });
    }
    await jobs.enqueue(body.event_id, { channel: channelId, threadTs: event.thread_ts ?? event.ts,
      slackUserId: event.user, text: event.text });
    tasks.run(work().then(() => {}));
    return reply.code(200).send();
  });
}
