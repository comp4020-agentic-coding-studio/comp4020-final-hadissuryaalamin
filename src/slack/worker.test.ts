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

it("never checkpoints or delivers a reply generated after the cleaner is unlinked mid-run", async () => {
  await new SlackJobs(db).enqueue("worker-unlinked-mid-run", {
    channel: "C1",
    threadTs: "t1",
    slackUserId: "UEVAL2",
    text: "hello",
  });
  const checkpoints: string[] = [];
  const originalCheckpoint = SlackJobs.prototype.checkpoint;
  vi.spyOn(SlackJobs.prototype, "checkpoint").mockImplementation(function (this: SlackJobs, job, reply) {
    checkpoints.push(reply);
    return originalCheckpoint.call(this, job, reply);
  });
  const runAssistant = vi.fn(async () => {
    // The identity is revoked while the model loop is pending.
    unlinkCleaner();
    return "protected reply";
  });
  const postThreadReply = vi.fn(async () => {});

  expect(await runSlackWorker(db, { runAssistant, postThreadReply })).toBe(1);

  expect(runAssistant).toHaveBeenCalledOnce();
  expect(checkpoints).toEqual([NOT_LINKED]);
  expect(postThreadReply).toHaveBeenCalledExactlyOnceWith("C1", "t1", NOT_LINKED);
  expect(postThreadReply).not.toHaveBeenCalledWith("C1", "t1", "protected reply");
});

it("never checkpoints or delivers a reply generated after the cleaner changes role mid-run", async () => {
  await new SlackJobs(db).enqueue("worker-reroled-mid-run", {
    channel: "C1",
    threadTs: "t1",
    slackUserId: "UEVAL2",
    text: "hello",
  });
  const checkpoints: string[] = [];
  const originalCheckpoint = SlackJobs.prototype.checkpoint;
  vi.spyOn(SlackJobs.prototype, "checkpoint").mockImplementation(function (this: SlackJobs, job, reply) {
    checkpoints.push(reply);
    return originalCheckpoint.call(this, job, reply);
  });
  const runAssistant = vi.fn(async () => {
    // The legacy SQLite schema only allows Admin/Cleaner; PostgreSQL owns the Stocktake roles.
    db.pragma("ignore_check_constraints = ON");
    try {
      db.prepare("UPDATE users SET role = 'storekeeper' WHERE id = ?").run(CLEANER_ID);
    } finally {
      db.pragma("ignore_check_constraints = OFF");
    }
    return "protected reply";
  });
  const postThreadReply = vi.fn(async () => {});

  expect(await runSlackWorker(db, { runAssistant, postThreadReply })).toBe(1);

  expect(runAssistant).toHaveBeenCalledOnce();
  expect(checkpoints).toEqual([NOT_LINKED]);
  expect(postThreadReply).toHaveBeenCalledExactlyOnceWith("C1", "t1", NOT_LINKED);
  expect(postThreadReply).not.toHaveBeenCalledWith("C1", "t1", "protected reply");
});

it("replaces a protected checkpoint with the safe reply when access is lost during the checkpoint", async () => {
  await new SlackJobs(db).enqueue("worker-unlinked-during-checkpoint", {
    channel: "C1",
    threadTs: "t1",
    slackUserId: "UEVAL2",
    text: "hello",
  });
  const checkpoints: string[] = [];
  const originalCheckpoint = SlackJobs.prototype.checkpoint;
  vi.spyOn(SlackJobs.prototype, "checkpoint").mockImplementation(async function (this: SlackJobs, job, reply) {
    checkpoints.push(reply);
    // The identity is revoked while the protected checkpoint is awaited and
    // before it resolves, so the worker cannot rely on its earlier check.
    if (reply === "protected reply") unlinkCleaner();
    return originalCheckpoint.call(this, job, reply);
  });
  const runAssistant = vi.fn(async () => "protected reply");
  const postThreadReply = vi.fn(async () => {});

  expect(await runSlackWorker(db, { runAssistant, postThreadReply })).toBe(1);

  expect(runAssistant).toHaveBeenCalledOnce();
  expect(checkpoints).toEqual(["protected reply", NOT_LINKED]);
  expect(postThreadReply).toHaveBeenCalledExactlyOnceWith("C1", "t1", NOT_LINKED);
  expect(postThreadReply).not.toHaveBeenCalledWith("C1", "t1", "protected reply");
});

it("refuses a fresh reply when the Slack link moves to another cleaner while the model runs", async () => {
  await new SlackJobs(db).enqueue("worker-relinked-mid-run", {
    channel: "C1",
    threadTs: "t1",
    slackUserId: "UEVAL2",
    text: "hello",
  });
  const checkpoints: string[] = [];
  const originalCheckpoint = SlackJobs.prototype.checkpoint;
  vi.spyOn(SlackJobs.prototype, "checkpoint").mockImplementation(function (this: SlackJobs, job, reply) {
    checkpoints.push(reply);
    return originalCheckpoint.call(this, job, reply);
  });
  const runAssistant = vi.fn(async () => {
    // Another cleaner now owns the Slack identity while the model is pending.
    db.prepare("UPDATE cleaners SET slack_user_id = NULL WHERE user_id = ?").run(CLEANER_ID);
    db.prepare("UPDATE cleaners SET slack_user_id = 'UEVAL2' WHERE user_id = ?").run(3);
    return "protected reply";
  });
  const postThreadReply = vi.fn(async () => {});

  expect(await runSlackWorker(db, { runAssistant, postThreadReply })).toBe(1);

  expect(runAssistant).toHaveBeenCalledOnce();
  expect(checkpoints).toEqual([NOT_LINKED]);
  expect(postThreadReply).toHaveBeenCalledExactlyOnceWith("C1", "t1", NOT_LINKED);
  expect(postThreadReply).not.toHaveBeenCalledWith("C1", "t1", "protected reply");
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
