import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createEvalFixture } from "../../evals/fixtures.ts";
import { createAssistantTelemetry } from "../assistant/telemetry.ts";
import { SlackJobs } from "./jobs.ts";
import { runSlackWorker } from "./worker.ts";

let db: ReturnType<typeof createEvalFixture>;
let exporter: InMemorySpanExporter;
let provider: TracerProvider;
let telemetry: ReturnType<typeof createAssistantTelemetry>;
const secret = "SYNTHETIC_PRIVATE_SLACK_PAYLOAD";

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", "worker-tracing-fixture-session");
  db = createEvalFixture();
  exporter = new InMemorySpanExporter();
  provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  await new SlackJobs(db).enqueue("synthetic-worker-event", { channel: secret, threadTs: secret, slackUserId: "UEVAL2", text: secret });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await provider.shutdown(); db.close(); });

it.each([true, false])("traces terminal fallback delivery (successful=%s) without recording payloads", async (success) => {
  db.prepare("UPDATE slack_jobs SET attempts=4,available_at=0").run();
  const runAssistant = vi.fn(async () => { throw new Error(secret); });
  const postThreadReply = vi.fn(async () => { if (!success) throw new Error(secret); });
  const logFailure = vi.fn();
  expect(await runSlackWorker(db, { runAssistant, postThreadReply, telemetry }, logFailure)).toBe(success ? 1 : 0);
  expect(runAssistant).toHaveBeenCalledTimes(1);
  expect(postThreadReply).toHaveBeenCalledExactlyOnceWith(secret, secret, "Could not complete that request right now. Please try again.");
  expect(logFailure).toHaveBeenCalledExactlyOnceWith();
  expect(db.prepare("SELECT status,payload,response,attempts FROM slack_jobs").get())
    .toEqual({ status: success ? "completed" : "dead", payload: null, response: null, attempts: 5 });
  const spans = exporter.getFinishedSpans();
  const job = spans.find((span) => span.name === "slack.job")!;
  const delivery = spans.find((span) => span.name.startsWith("Slack reply: "))!;
  expect(spans).toHaveLength(2);
  expect(delivery.parentSpanContext?.spanId).toBe(job.spanContext().spanId);
  expect(delivery.attributes["langfuse.observation.metadata.fallbackReply"]).toBe("true");
  expect(delivery.attributes["langfuse.observation.metadata.attempt"]).toBe("5");
  expect(delivery.attributes["langfuse.observation.metadata.status"]).toBe(success ? '"completed"' : '"error"');
  expect(JSON.parse(delivery.attributes["langfuse.observation.output"] as string))
    .toEqual({ outcome: success ? "delivered" : "delivery_failed" });
  expect(JSON.stringify(spans.map((span) => ({ attributes: span.attributes, events: span.events })))).not.toContain(secret);
});

it("does not send or complete a reply after losing the lease", async () => {
  vi.spyOn(SlackJobs.prototype, "checkpoint").mockResolvedValue(false);
  const postThreadReply = vi.fn();
  expect(await runSlackWorker(db, { runAssistant: vi.fn(async () => "reply"), postThreadReply, telemetry })).toBe(0);
  expect(postThreadReply).not.toHaveBeenCalled();
  expect(db.prepare("SELECT status,response FROM slack_jobs").get()).toEqual({ status: "processing", response: null });
  const spans = exporter.getFinishedSpans();
  expect(spans).toHaveLength(1);
  expect(spans[0].attributes["langfuse.observation.metadata.status"]).toBe('"lease_lost"');
});
