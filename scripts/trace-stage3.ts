import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, openSync, writeFileSync, closeSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createCloudTelemetryProvider, LANGFUSE_TOKYO } from "../src/assistant/cloud-telemetry.ts";
import { createAssistantTelemetry } from "../src/assistant/telemetry.ts";
import { runAssistant } from "../src/assistant/client.ts";
import { getUsageSummary } from "../src/assistant/usage.ts";
import { createEvalFixture } from "../evals/fixtures.ts";
import { GOLDEN_SET } from "../evals/golden.ts";
import { startReplayServer } from "../evals/replay.ts";
import { SlackJobs } from "../src/slack/jobs.ts";
import { runSlackWorker } from "../src/slack/worker.ts";

/** Explicit external telemetry smoke; synthetic SQLite and a loopback model only. */
export async function traceStage3(options: { showDemoIO?: boolean } = {}) {
  const provider = createCloudTelemetryProvider();
  if (!provider) throw new Error("Configure the opt-in Tokyo project keys; remove inherited OTLP exporter settings.");
  const telemetry = createAssistantTelemetry(provider, process.env, { syntheticIO: options.showDemoIO === true });
  const settings = { DATABASE_URL: "", ASSISTANT_TEST_STUB: "0", ASSISTANT_ORCHESTRATION: "legacy",
    SESSION_SECRET: randomBytes(32).toString("hex"), ANTHROPIC_AUTH_TOKEN: "stage3-loopback-fixture",
    ANTHROPIC_BASE_URL: "", ANTHROPIC_MODEL: "scripted-replay", LANGSMITH_TRACING: "false", LANGCHAIN_TRACING_V2: "false" };
  const saved = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const startedAt = new Date().toISOString();
  try {
    const scenario = GOLDEN_SET.find((test) => test.id === "confirm-claim")!;
    for (const orchestration of ["legacy", "langgraph"]) {
      process.env.ASSISTANT_ORCHESTRATION = orchestration;
      const db = createEvalFixture();
      try {
        const replay = await startReplayServer();
        try {
          process.env.ANTHROPIC_BASE_URL = replay.baseURL;
          await telemetry.observe("assistant.request", { channel: "eval", synthetic: true, orchestration,
            scenario: "claim_delivery_retry", debugIO: options.showDemoIO === true }, async (scope) => {
            scope.recordDemoIO({ input: { scenario: "claim_delivery_retry", messages: scenario.turns.map((turn) => turn.message),
              fixture: { cleaner: "alice", property: "Unit 4" }, simulatedFailure: "First confirmation delivery throws" } });
            const jobs = new SlackJobs(db);
            let assistantCalls = 0, deliveryCalls = 0;
            const replies: string[] = [];
            const deps = {
              telemetry: { observe: scope.observe, flush: telemetry.flush, shutdown: telemetry.shutdown },
              runAssistant: async (message: string, ctx: Parameters<typeof runAssistant>[1]) => {
                const turn = scenario.turns[assistantCalls++];
                assert(turn, "Retry unexpectedly invoked the assistant");
                assert.equal(message, turn.message);
                replay.begin(turn);
                const reply = await runAssistant(message, ctx, turn.history);
                replay.verify();
                assert(turn.reply.every((pattern) => new RegExp(pattern, "i").test(reply)));
                return reply;
              },
              postThreadReply: async (_channel: string, _thread: string, reply: string) => {
                replies.push(reply);
                if (++deliveryCalls === 2) throw new Error("Synthetic delivery failure");
              },
            };
            const input = { channel: "CSTAGE3SYNTHETIC", threadTs: "synthetic-thread", slackUserId: "UEVAL2" };
            await jobs.enqueue("synthetic-proposal", { ...input, text: scenario.turns[0].message });
            assert.equal(await runSlackWorker(db, deps), 1);
            await jobs.enqueue("synthetic-confirmation", { ...input, text: scenario.turns[1].message });
            assert.equal(await runSlackWorker(db, deps), 0);
            assert.deepEqual(db.prepare("SELECT status,attempts FROM slack_jobs WHERE event_id='synthetic-confirmation'").get(),
              { status: "pending", attempts: 1 });
            const owner = db.prepare("SELECT cleaner_id FROM picks WHERE property_id = 4").get() as { cleaner_id: number };
            const pending = db.prepare("SELECT count(*) AS count FROM pending_proposals").get() as { count: number };
            assert.equal(owner.cleaner_id, 2);
            assert.equal(pending.count, 0);
            // Disposable fixture only: make the queued retry due without waiting 30 seconds.
            db.prepare("UPDATE slack_jobs SET available_at=0 WHERE event_id='synthetic-confirmation'").run();
            assert.equal(await runSlackWorker(db, deps), 1);
            assert.deepEqual(db.prepare("SELECT status,attempts FROM slack_jobs WHERE event_id='synthetic-confirmation'").get(),
              { status: "completed", attempts: 2 });
            assert.equal(assistantCalls, 2);
            assert.equal(deliveryCalls, 3);
            assert.equal(replies[1], replies[2]);
            assert.equal(getUsageSummary(db).totalRequests, 2);
            scope.update({ outcome: "scenario_verified", scenario: "claim_delivery_retry" });
            scope.recordDemoIO({ output: { fixture: { cleaner: "alice", property: "Unit 4", claimed: true },
              assistantCalls, deliveryCalls, sentReplies: replies, reusedReply: replies[1] === replies[2],
              usageRecords: getUsageSummary(db).totalRequests, pendingProposalCount: pending.count } });
          });
        } finally { await replay.close(); }
      } finally { db.close(); }
    }
    // Strict SDK flush detects transport failure; the application uses the forgiving wrapper.
    await provider.forceFlush({ timeoutMillis: 2_000 });
    return { complete: true, transportAccepted: true, uiVerified: false, startedAt,
      finishedAt: new Date().toISOString(), destination: LANGFUSE_TOKYO, synthetic: true,
      variants: ["legacy", "langgraph"], messages: 4, paidApiCalls: 0, tokens: null,
      scenario: "claim_delivery_retry", simulatedDeliveryFailures: 2, realSlackCalls: 0,
      debugIO: options.showDemoIO === true,
      evidence: "Scripted proposal/confirmation with the real local durable worker, simulated delivery failure and stored-reply retry. No real Slack send. Transport acceptance is not UI verification or live model quality." };
  } finally {
    try { await telemetry.shutdown(); }
    finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
  }
}

async function main() {
  const { values } = parseArgs({ options: { "show-demo-io": { type: "boolean", default: false } } });
  const directory = resolve("data/stage3-cloud");
  mkdirSync(directory, { recursive: true });
  const path = resolve(directory, `smoke-${randomUUID()}.json`);
  const file = openSync(path, "wx", 0o600);
  try {
    const report = await traceStage3({ showDemoIO: values["show-demo-io"] });
    writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
    console.log(`Synthetic trace transport accepted. Inspect ${LANGFUSE_TOKYO} from ${report.startedAt}.`);
    console.log(`UI verification is still required. Receipt: ${path}`);
  } catch {
    writeFileSync(file, JSON.stringify({ complete: false, transportAccepted: false, uiVerified: false,
      error: "Check local opt-in Tokyo project configuration and connectivity; no paid provider fallback was attempted." }) + "\n");
    process.exitCode = 1;
    console.error("Synthetic Cloud trace smoke did not complete. See the private receipt; no credentials were logged.");
  } finally { closeSync(file); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
