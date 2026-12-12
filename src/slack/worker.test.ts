import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEvalFixture } from "../../evals/fixtures.ts";
import { SlackJobs } from "./jobs.ts";
import { runSlackWorker } from "./worker.ts";

const NOT_LINKED = "Your Slack account isn't linked to a cleaner account yet. Ask an Admin to link it.";
const CLEANER_ID = 2; // evals/fixtures.ts: alice, slack_user_id UEVAL2

let db: ReturnType<typeof createEvalFixture>;

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "worker-identity-fixture-session");
  db = createEvalFixture();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  db.close();
});

function unlinkCleaner(): void {
  // Makes the linked identity disappear while the job row (with its reply)
  // survives, standing in for a removed or re-roled Slack user.
  db.prepare("UPDATE cleaners SET slack_user_id = NULL WHERE user_id = ?").run(CLEANER_ID);
}

it("rechecks the linked identity before running the model", async () => {
  await new SlackJobs(db).enqueue("worker-unlinked", {
    channel: "C1",
    threadTs: "t1",
    slackUserId: "UEVAL2",
    text: "hello",
  });
  unlinkCleaner();
  const runAssistant = vi.fn(async () => "reply");
  const postThreadReply = vi.fn(async () => {});

  expect(await runSlackWorker(db, { runAssistant, postThreadReply })).toBe(1);

  expect(runAssistant).not.toHaveBeenCalled();
  expect(postThreadReply).toHaveBeenCalledExactlyOnceWith("C1", "t1", NOT_LINKED);
});

it("refuses to deliver a cached reply once the identity is gone", async () => {
  const jobs = new SlackJobs(db);
  await jobs.enqueue("worker-cached", {
    channel: "C1",
    threadTs: "t1",
    slackUserId: "UEVAL2",
    text: "hello",
  });
  // Establish a reply checkpoint as a previous attempt would have.
  const firstLease = (await jobs.claim())!;
  expect(await jobs.checkpoint(firstLease, "cached protected reply")).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 2));
  db.prepare("UPDATE slack_jobs SET status='pending', available_at=0, lease_token=NULL").run();
  unlinkCleaner();

  const runAssistant = vi.fn(async () => "reply");
  const postThreadReply = vi.fn(async () => {});
  expect(await runSlackWorker(db, { runAssistant, postThreadReply })).toBe(1);

  expect(runAssistant).not.toHaveBeenCalled();
  expect(postThreadReply).toHaveBeenCalledExactlyOnceWith("C1", "t1", NOT_LINKED);
});

it("still delivers a cached reply while the identity is valid", async () => {
  const jobs = new SlackJobs(db);
  await jobs.enqueue("worker-cached-ok", {
    channel: "C1",
    threadTs: "t1",
    slackUserId: "UEVAL2",
    text: "hello",
  });
  const firstLease = (await jobs.claim())!;
  expect(await jobs.checkpoint(firstLease, "cached protected reply")).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 2));
  db.prepare("UPDATE slack_jobs SET status='pending', available_at=0, lease_token=NULL").run();

  const runAssistant = vi.fn(async () => "reply");
  const postThreadReply = vi.fn(async () => {});

  expect(await runSlackWorker(db, { runAssistant, postThreadReply })).toBe(1);

  expect(runAssistant).not.toHaveBeenCalled();
  expect(postThreadReply).toHaveBeenCalledExactlyOnceWith("C1", "t1", "cached protected reply");
});
