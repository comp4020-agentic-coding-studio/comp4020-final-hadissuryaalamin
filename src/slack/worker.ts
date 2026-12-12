import type { ApplicationDatabase } from "../db/postgres.ts";
import type { CleanerRow } from "../db/types.ts";
import { runAssistant as realRunAssistant } from "../assistant/client.ts";
import { postThreadReply as realPostThreadReply } from "./client.ts";
import { SlackJobs } from "./jobs.ts";
import { disabledTelemetry, type ManagedTelemetry } from "../assistant/telemetry.ts";

const NOT_LINKED_REPLY = "Your Slack account isn't linked to a cleaner account yet. Ask an Admin to link it.";

export interface SlackDeps {
  postThreadReply?: typeof realPostThreadReply;
  runAssistant?: typeof realRunAssistant;
  telemetry?: ManagedTelemetry;
}

/** Each lease outlives the bounded model loop and outbound request. */
export async function runSlackWorker(db: ApplicationDatabase, deps: SlackDeps = {}, logFailure: () => void = () => {}): Promise<number> {
  const jobs = new SlackJobs(db);
  const telemetry = deps.telemetry ?? disabledTelemetry;
  try {
    await jobs.cleanup();
    let processed = 0;
    // Two model loops fit the intended 300s invocation budget; scheduling is set at deployment.
    for (let count=0; count<2; count++) {
      const job = await jobs.claim();
      if (!job) break;
      await telemetry.observe("slack.job", { channel: "slack", attempt: job.attempts, reusedReply: job.response !== null }, async (scope) => {
        let demoReply: string | undefined;
        const send = (channel: string, threadTs: string, response: string, fallbackReply = false) =>
          scope.observe("slack.delivery", { channel: "slack", attempt: job.attempts,
            reusedReply: job.response !== null, fallbackReply }, async (delivery) => {
            delivery.recordDemoIO({ input: { channel, threadTs, text: response } });
            try {
              await (deps.postThreadReply ?? realPostThreadReply)(channel, threadTs, response);
              delivery.update({ status: "completed", outcome: "delivered" });
              delivery.recordDemoIO({ output: { accepted: true } });
            } catch (error) {
              delivery.update({ status: "error", outcome: "delivery_failed" });
              delivery.recordDemoIO({ output: { accepted: false, error: "Send operation failed" } });
              throw error;
            }
          });
        try {
          const input = jobs.input(job);
          scope.recordDemoIO({ input });
          const linkedCleaner = async (userId?: number) => {
            const sql = "SELECT c.* FROM cleaners c JOIN users u ON u.id = c.user_id WHERE c.slack_user_id = ? AND u.role = 'cleaner'";
            return (userId === undefined
              ? await db.prepare(sql).get(input.slackUserId)
              : await db.prepare(`${sql} AND c.user_id = ?`).get(input.slackUserId, userId)) as CleanerRow | undefined;
          };
          // Recheck the linked identity on every attempt, cached reply included:
          // a removed or re-roled Slack user must never receive a retained reply.
          const cleaner = await linkedCleaner();
          const linkedUserId = cleaner?.user_id;
          let response = jobs.response(job);
          let protectedReply = response !== undefined;
          if (!cleaner) { response = NOT_LINKED_REPLY; protectedReply = false; }
          else if (response === undefined) {
            if (input.text.length>2000) response = "That message is too long. Please send at most 2000 characters.";
            else {
              response = await (deps.runAssistant ?? realRunAssistant)(input.text, { db, role: "cleaner", userId: cleaner.user_id, via: "slack",
                ...(deps.telemetry ? { telemetry: scope } : {}) });
              protectedReply = true;
            }
          }
          // A fresh reply belongs to the linked Cleaner this attempt started
          // with. Comparing the user ID after generation also catches the Slack
          // identity moving to a different Cleaner while the model was pending;
          // a removed or re-roled identity fails the same check.
          if (protectedReply && (linkedUserId === undefined || !await linkedCleaner(linkedUserId))) {
            response = NOT_LINKED_REPLY;
            protectedReply = false;
          }
          if (!await jobs.checkpoint(job,response)) { scope.update({ status: "lease_lost" }); return; }
          // The checkpoint is awaited, so access can change while it is in
          // flight. Recheck the same attempt's linked identity before any
          // protected outbound delivery and replace a retained protected
          // checkpoint with the existing safe reply where the lease allows.
          if (protectedReply && linkedUserId !== undefined && !await linkedCleaner(linkedUserId)) {
            response = NOT_LINKED_REPLY;
            protectedReply = false;
            if (!await jobs.checkpoint(job, response)) { scope.update({ status: "lease_lost" }); return; }
          }
          demoReply = response;
          await send(input.channel,input.threadTs,response);
          await jobs.complete(job);
          processed++;
          scope.update({ status: "completed" });
          scope.recordDemoIO({ output: { status: "completed", reply: response, reusedReply: job.response !== null } });
        } catch {
          scope.update({ status: "error" });
          scope.recordDemoIO({ output: { status: "error", reply: demoReply ?? null, retryScheduled: job.attempts < 5 } });
          // Never log input, reply, tokens, connection strings, or provider errors.
          logFailure();
          if (job.attempts>=5 && job.response===null) {
            try {
              const input=jobs.input(job);
              const response="Could not complete that request right now. Please try again.";
              if (await jobs.checkpoint(job,response)) {
                await send(input.channel,input.threadTs,response,true);
                await jobs.complete(job);
                processed++;
                return;
              }
            } catch { /* Exhaustion still clears private payloads below. */ }
          }
          await jobs.fail(job);
        }
      });
    }
    return processed;
  } finally {
    // Outside the job retry catch: telemetry must not requeue completed business work.
    try { await telemetry.flush(); } catch { /* No private telemetry failures in worker logs. */ }
  }
}
