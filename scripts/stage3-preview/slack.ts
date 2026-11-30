import { PostgresDatabase, type ApplicationDatabase } from "../../src/db/postgres.ts";
import { SlackJobs, type SlackJob } from "../../src/slack/jobs.ts";
import { assertPreviewEnvironment } from "./runtime.ts";

/** Preview package only: durable attempt numbers survive cold starts and retries. */
export function createPreviewReplySender(db: ApplicationDatabase) {
  return async (channel: string, threadTs: string, text: string): Promise<void> => {
    assertPreviewEnvironment(process.env);
    if (!/^stage3-delivery-retry-[0-9a-f-]{36}$/.test(threadTs)) return;
    const job = (db instanceof PostgresDatabase
      ? (await db.query("SELECT * FROM staycrew.slack_jobs WHERE event_id = $1", [threadTs])).rows[0]
      : db.prepare("SELECT * FROM slack_jobs WHERE event_id = ?").get(threadTs)) as
      (SlackJob & { status: string }) | undefined;
    if (!job || job.status !== "processing" || job.response === null || job.attempts < 1) {
      throw new Error("Synthetic delivery requires a checkpointed job");
    }
    const jobs = new SlackJobs(db), input = jobs.input(job);
    if (input.channel !== channel || input.threadTs !== threadTs || jobs.response(job) !== text) {
      throw new Error("Synthetic delivery does not match its checkpoint");
    }
    if (job.attempts === 1) throw new Error("Synthetic delivery failure");
  };
}
