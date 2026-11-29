import { createHmac } from "node:crypto";
import fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { waitUntil } from "@vercel/functions";
import { BatchSpanProcessor, InMemorySpanExporter, TracerProvider } from "@opentelemetry/sdk-trace";
import { createEvalFixture } from "../../evals/fixtures.ts";
import assistantRoutes from "../api/assistant.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../auth/session.ts";
import { createAssistantTelemetry } from "./telemetry.ts";
import { getUsageSummary } from "./usage.ts";

const { createMock } = vi.hoisted(() => ({ createMock: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({ default: vi.fn(function () { return { messages: { create: createMock } }; }) }));
vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn(), attachDatabasePool: vi.fn() }));
// Only the buildApp ownership test imports the application singleton module.
vi.mock("../db/index.ts", () => ({ db: databaseForServer }));
let databaseForServer: ReturnType<typeof createEvalFixture>;
let db: ReturnType<typeof createEvalFixture>;
let exporter: InMemorySpanExporter;
let provider: TracerProvider;
let telemetry: ReturnType<typeof createAssistantTelemetry>;

const secret = "SYNTHETIC_PRIVATE_TELEMETRY_FAILURE";
const cookie = () => `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken({ user_id: 2, role: "cleaner" }))}`;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("SESSION_SECRET", "telemetry-route-fixture-session");
  vi.stubEnv("ASSISTANT_TEST_STUB", "0");
  vi.stubEnv("ASSISTANT_ORCHESTRATION", "legacy");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("ANTHROPIC_BASE_URL", undefined);
  vi.stubEnv("SLACK_TEST_STUB", "1");
  vi.stubEnv("SLACK_SIGNING_SECRET", "synthetic-slack-signing");
  vi.stubEnv("SLACK_CHANNEL_ID", "CFIXTURE");
  db = createEvalFixture();
  exporter = new InMemorySpanExporter();
  provider = new TracerProvider({ spanProcessors: [new BatchSpanProcessor({ exporter, scheduledDelayMillis: 60_000 })] });
  telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  createMock.mockResolvedValue({ content: [{ type: "text", text: "Synthetic reply." }], usage: { input_tokens: 10, output_tokens: 5 } });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await provider.shutdown(); db.close(); });

it.each([200, 502])("registers response flush with waitUntil for HTTP %s and keeps the provider warm", async (status) => {
  const app = fastify();
  app.register(assistantRoutes, { db, telemetry });
  const shutdown = vi.spyOn(provider, "shutdown");
  if (status === 502) createMock.mockRejectedValueOnce(new Error(secret));
  try {
    const response = await app.inject({ method: "POST", url: "/api/assistant", headers: { cookie: cookie() }, payload: { message: "Synthetic question" } });
    expect(response.statusCode).toBe(status);
    expect(response.body).not.toContain(secret);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await app.close();
    expect(exporter.getFinishedSpans()).toHaveLength(status === 200 ? 3 : 2);
    expect(shutdown).not.toHaveBeenCalled();
    expect(getUsageSummary(db).totalRequests).toBe(1);
  } finally { await app.close(); }
});

it("keeps a completed reply when Vercel registration and provider flushing fail", async () => {
  vi.mocked(waitUntil).mockImplementation(() => { throw new Error(secret); });
  vi.spyOn(provider, "forceFlush").mockRejectedValue(new Error(secret));
  const app = fastify();
  app.register(assistantRoutes, { db, telemetry });
  try {
    const response = await app.inject({ method: "POST", url: "/api/assistant", headers: { cookie: cookie() }, payload: { message: "Synthetic question" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ reply: "Synthetic reply." });
    await app.close();
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(getUsageSummary(db).totalRequests).toBe(1);
  } finally { await app.close(); }
});

it("returns web and Slack acknowledgements before flush, then drains child tasks before owner shutdown", async () => {
  databaseForServer = db;
  const { buildApp } = await import("../server.ts");
  const app = buildApp({ telemetry });
  let finish!: () => void;
  const flush = vi.spyOn(provider, "forceFlush").mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  const shutdown = vi.spyOn(provider, "shutdown");
  const exported = vi.spyOn(exporter, "export");
  try {
    expect((await app.inject({ method: "POST", url: "/api/assistant", headers: { cookie: cookie() }, payload: { message: "Synthetic question" } })).statusCode).toBe(200);
    await vi.waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
    vi.stubEnv("ASSISTANT_TEST_STUB", "1");
    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload = JSON.stringify({ type: "event_callback", event_id: "synthetic-close-event",
      event: { type: "message", channel: "CFIXTURE", user: "UEVAL2", text: "Synthetic request", ts: "fixture-thread" } });
    const signature = "v0=" + createHmac("sha256", "synthetic-slack-signing").update(`v0:${timestamp}:${payload}`).digest("hex");
    expect((await app.inject({ method: "POST", url: "/api/slack/events", payload,
      headers: { "content-type": "application/json", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature } })).statusCode).toBe(200);
    await vi.waitFor(() => expect(db.prepare("SELECT status FROM slack_jobs").get()).toEqual({ status: "completed" }));
    const closed = app.close();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(shutdown).not.toHaveBeenCalled();
    finish();
    await closed;
    expect(flush).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(exported).toHaveBeenCalled();
    expect(vi.mocked(waitUntil).mock.calls.length).toBeGreaterThanOrEqual(2);
  } finally { finish?.(); await app.close(); }
});
