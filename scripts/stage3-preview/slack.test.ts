import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createEvalFixture } from "../../evals/fixtures.ts";
import { createAssistantTelemetry } from "../../src/assistant/telemetry.ts";
import { SlackJobs } from "../../src/slack/jobs.ts";
import { runSlackWorker } from "../../src/slack/worker.ts";
import { PREVIEW_MODEL_TOKEN, startPreviewModel } from "./model.ts";
import { PREVIEW_PROJECT, PREVIEW_ROLE } from "./runtime.ts";
import { createPreviewReplySender } from "./slack.ts";

afterEach(() => { vi.unstubAllEnvs(); });

it.each(["legacy", "langgraph"])("retries a failed Preview confirmation from durable state without another model call (%s)", async mode => {
  const db = createEvalFixture(), model = await startPreviewModel();
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  for (const [key, value] of Object.entries({ VERCEL: "1", VERCEL_ENV: "preview", ASSISTANT_ORCHESTRATION: mode,
    ASSISTANT_TEST_STUB: "0", SLACK_TEST_STUB: "1", SLACK_BOT_TOKEN: "", ANTHROPIC_API_KEY: "",
    IMPORT_DATABASE_URL: "", RAG_DATABASE_URL: "", SESSION_SECRET: "synthetic-preview-retry-session",
    ANTHROPIC_AUTH_TOKEN: PREVIEW_MODEL_TOKEN, ANTHROPIC_MODEL: "scripted-replay", ANTHROPIC_BASE_URL: model.baseURL,
    DATABASE_URL: `postgresql://${PREVIEW_ROLE}.${PREVIEW_PROJECT}:unused@aws-1-ap-southeast-2.pooler.supabase.com:6543/postgres` })) vi.stubEnv(key, value);
  const jobs = new SlackJobs(db), eventId = `stage3-delivery-retry-${randomUUID()}`;
  const input = { channel: "synthetic-channel", slackUserId: "UEVAL2", threadTs: eventId, text: "Yes, confirm that claim." };
  try {
    const deps = { telemetry, postThreadReply: createPreviewReplySender(db) };
    await jobs.enqueue("synthetic-proposal", { ...input, threadTs: "synthetic-proposal", text: "Claim Unit 4 for me." });
    expect(await runSlackWorker(db, deps)).toBe(1);
    expect(db.prepare("select count(*) as n from picks where property_id=4").get()).toEqual({ n: 0 });
    await jobs.enqueue(eventId, input);
    expect(await runSlackWorker(db, deps)).toBe(0);
    const failed = db.prepare("select * from slack_jobs where event_id=?").get(eventId) as {
      status: string; attempts: number; payload: string; response: string; available_at: number;
    };
    expect(failed).toMatchObject({ status: "pending", attempts: 1 });
    expect(failed.payload).not.toContain(input.text);
    expect(failed.response).not.toContain("Claimed Unit 4");
    expect(failed.available_at).toBeGreaterThan(Date.now() + 25_000);
    expect(db.prepare("select cleaner_id from picks where property_id=4").get()).toEqual({ cleaner_id: 2 });
    expect(model.requests()).toBe(4);
    expect(db.prepare("select count(*) as n from assistant_usage").get()).toEqual({ n: 2 });
    await jobs.enqueue(eventId, input);
    expect(await runSlackWorker(db, deps)).toBe(0); // Scheduled delay and deduplication remain authoritative.
    db.prepare("update slack_jobs set available_at=0 where event_id=?").run(eventId);
    // Recreate the sender to model a different invocation, without shared failure counters.
    expect(await runSlackWorker(db, { telemetry, postThreadReply: createPreviewReplySender(db) })).toBe(1);
    expect(db.prepare("select status,attempts,payload,response from slack_jobs where event_id=?").get(eventId))
      .toEqual({ status: "completed", attempts: 2, payload: null, response: null });
    expect(db.prepare("select count(*) as n from picks where property_id=4").get()).toEqual({ n: 1 });
    expect(db.prepare("select count(*) as n from assistant_usage").get()).toEqual({ n: 2 });
    expect(model.requests()).toBe(4);
    await provider.forceFlush();
    const spans = exporter.getFinishedSpans();
    expect(spans.filter(span => span.name === "call_model")).toHaveLength(4);
    expect(spans.some(span => span.name === "Slack reply: delivery_failed")).toBe(true);
    expect(spans.some(span => span.name === "slack.job" &&
      span.attributes["langfuse.observation.metadata.reusedReply"] === "true" &&
      span.attributes["langfuse.observation.metadata.attempt"] === "2")).toBe(true);
    vi.stubEnv("VERCEL_ENV", "production");
    await expect(createPreviewReplySender(db)(input.channel, "ordinary-thread", "reply")).rejects.toThrow("configuration rejected");
  } finally { await provider.shutdown(); db.close(); await model.close(); }
});
