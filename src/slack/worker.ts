import type { ApplicationDatabase } from "../db/postgres.ts";
import type { CleanerRow } from "../db/types.ts";
import { runAssistant as realRunAssistant } from "../assistant/client.ts";
import { postThreadReply as realPostThreadReply } from "./client.ts";
import { SlackJobs } from "./jobs.ts";

export interface SlackDeps {
  postThreadReply?: typeof realPostThreadReply;
  runAssistant?: typeof realRunAssistant;
}

/** Each lease outlives the bounded model loop and outbound request. */
export async function runSlackWorker(db: ApplicationDatabase, deps: SlackDeps = {}, logFailure: () => void = () => {}): Promise<number> {
  const jobs = new SlackJobs(db);
  await jobs.cleanup();
  let processed = 0;
  // Two model loops fit the intended 300s invocation budget; scheduling is set at deployment.
  for (let count=0; count<2; count++) {
    const job = await jobs.claim();
    if (!job) break;
    try {
      const input = jobs.input(job);
      let response = jobs.response(job);
      if (response === undefined) {
        const cleaner = await db.prepare("SELECT * FROM cleaners WHERE slack_user_id = ?").get(input.slackUserId) as CleanerRow | undefined;
        if (!cleaner) response = "Your Slack account isn't linked to a cleaner account yet. Ask an Admin to link it.";
        else if (input.text.length>2000) response = "That message is too long. Please send at most 2000 characters.";
        else response = await (deps.runAssistant ?? realRunAssistant)(input.text, { db, role: "cleaner", userId: cleaner.user_id, via: "slack" });
      }
      if (!await jobs.checkpoint(job,response)) continue;
      await (deps.postThreadReply ?? realPostThreadReply)(input.channel,input.threadTs,response);
      await jobs.complete(job);
      processed++;
    } catch {
      // Never log input, reply, tokens, connection strings, or provider errors.
      logFailure();
      if (job.attempts>=5 && job.response===null) {
        try {
          const input=jobs.input(job);
          const response="Could not complete that request right now. Please try again.";
          if (await jobs.checkpoint(job,response)) {
            await (deps.postThreadReply ?? realPostThreadReply)(input.channel,input.threadTs,response);
            await jobs.complete(job);
            processed++;
            continue;
          }
        } catch { /* Exhaustion still clears private payloads below. */ }
      }
      await jobs.fail(job);
    }
  }
  return processed;
}
