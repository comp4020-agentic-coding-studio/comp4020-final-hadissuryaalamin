import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { trace } from "@opentelemetry/api";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCloudTelemetryProvider, LANGFUSE_TOKYO } from "./cloud-telemetry.ts";
import { createAssistantTelemetry } from "./telemetry.ts";
import { traceStage3 } from "../../scripts/trace-stage3.ts";

const transport = vi.hoisted(() => ({ url: "", configs: [] as Record<string, unknown>[] }));
vi.mock("@opentelemetry/exporter-trace-otlp-http", async (original) => {
  const actual = await original<typeof import("@opentelemetry/exporter-trace-otlp-http")>();
  return { OTLPTraceExporter: vi.fn(function (config) {
    transport.configs.push(config);
    // Real exporter/serialization, forced to loopback; never contact a real Cloud project.
    return new actual.OTLPTraceExporter({ ...config, url: transport.url });
  }) };
});

const configured = { ASSISTANT_TELEMETRY: "1", LANGFUSE_BASE_URL: LANGFUSE_TOKYO,
  LANGFUSE_PUBLIC_KEY: "pk-lf-synthetic", LANGFUSE_SECRET_KEY: "sk-lf-synthetic" };
let server: Server;
let provider: ReturnType<typeof createCloudTelemetryProvider>;
let bodies: string[];
let headers: Record<string, string | string[] | undefined>[];
let responseCode: number;

beforeEach(async () => {
  transport.configs = []; bodies = []; headers = []; responseCode = 200;
  for (const key of Object.keys(process.env).filter((key) => key.startsWith("OTEL_EXPORTER_OTLP"))) vi.stubEnv(key, "");
  server = createServer(async (request, response) => {
    let raw = ""; for await (const chunk of request) raw += chunk;
    bodies.push(raw); headers.push(request.headers);
    response.writeHead(responseCode, { "content-type": "application/json" });
    response.end(responseCode === 200 ? "{}" : "SYNTHETIC_PRIVATE_EXPORT_ERROR");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing synthetic port");
  transport.url = `http://127.0.0.1:${address.port}/api/public/otel/v1/traces`;
});
afterEach(async () => { await provider?.shutdown(); await new Promise<void>((resolve) => server.close(() => resolve())); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it.each([
  { ...configured, ASSISTANT_TELEMETRY: "0" },
  { ...configured, ASSISTANT_TELEMETRY: undefined },
  { ...configured, LANGFUSE_PUBLIC_KEY: "" },
  { ...configured, LANGFUSE_SECRET_KEY: "sk-lf-synthetic\nPRIVATE" },
  { ...configured, LANGFUSE_BASE_URL: "https://jp.cloud.langfuse.com.attacker.invalid" },
  { ...configured, LANGFUSE_BASE_URL: "https://us.cloud.langfuse.com" },
])("does not construct an exporter for disabled or invalid configuration %#", (env) => {
  expect(createCloudTelemetryProvider(env)).toBeUndefined();
  expect(transport.configs).toEqual([]);
});

it("rejects inherited OTLP headers instead of merging unrelated credentials", () => {
  vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "x-private=SYNTHETIC_PRIVATE_HEADER");
  expect(createCloudTelemetryProvider(configured)).toBeUndefined();
  expect(createCloudTelemetryProvider({ ...configured, OTEL_EXPORTER_OTLP_HEADERS: "" })).toBeUndefined();
  expect(transport.configs).toEqual([]);
});

it("sends nested safe Langfuse observations with explicit Tokyo auth and a static resource", async () => {
  vi.stubEnv("OTEL_RESOURCE_ATTRIBUTES", "private.value=SYNTHETIC_PRIVATE_RESOURCE");
  const global = trace.getTracerProvider();
  provider = createCloudTelemetryProvider(configured);
  const telemetry = createAssistantTelemetry(provider, configured);
  await telemetry.observe("assistant.request", { channel: "eval", synthetic: true,
    input: "SYNTHETIC_PRIVATE_MESSAGE", password: "SYNTHETIC_PRIVATE_PASSWORD" }, async (scope) => {
    await scope.observe("call_model", { model: "scripted-replay", inputTokens: 10, outputTokens: 5 }, () => {});
    await scope.observe("retrieval", { sourceCount: 1, retrievedChunks: [{ id: 7, similarity: 0.9 }],
      output: "SYNTHETIC_PRIVATE_DOCUMENT" }, () => {});
  });
  expect(bodies).toEqual([]);
  await telemetry.flush();
  expect(bodies).toHaveLength(1);
  expect(transport.configs[0]).toMatchObject({ url: `${LANGFUSE_TOKYO}/api/public/otel/v1/traces`, timeoutMillis: 1_000 });
  expect(headers[0].authorization).toBe(`Basic ${Buffer.from("pk-lf-synthetic:sk-lf-synthetic").toString("base64")}`);
  expect(headers[0]["x-langfuse-ingestion-version"]).toBe("4");
  expect(bodies.join("")).not.toMatch(/SYNTHETIC_PRIVATE|pk-lf-|sk-lf-|telemetry\.sdk|process\./);
  const resource = JSON.parse(bodies[0]).resourceSpans[0];
  expect(resource.resource.attributes).toEqual([{ key: "service.name", value: { stringValue: "staycrew" } }]);
  const spans = resource.scopeSpans.flatMap((scope: { spans: { name: string; traceId: string; spanId: string; parentSpanId?: string }[] }) => scope.spans);
  const root = spans.find((span: { name: string }) => span.name === "assistant.request");
  expect(spans).toHaveLength(3);
  expect(spans.filter((span: { name: string }) => span.name !== "assistant.request").every((span: { parentSpanId: string; traceId: string }) => span.parentSpanId === root.spanId && span.traceId === root.traceId)).toBe(true);
  expect(bodies[0]).toContain("langfuse.observation.usage_details");
  expect(trace.getTracerProvider()).toBe(global);
});

it("keeps business work single-execution when the real exporter rejects a batch", async () => {
  responseCode = 400;
  provider = createCloudTelemetryProvider(configured);
  const telemetry = createAssistantTelemetry(provider, configured);
  const work = vi.fn(() => "business result");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await telemetry.observe("assistant.request", { synthetic: true }, work)).toBe("business result");
  await expect(telemetry.flush()).resolves.toBeUndefined();
  expect(work).toHaveBeenCalledTimes(1);
  expect(bodies).toHaveLength(1);
  expect(error).not.toHaveBeenCalled();
});

it.each([200, 400])("runs the actual synthetic claim smoke and reports transport status %i honestly", async (code) => {
  for (const [key, value] of Object.entries(configured)) vi.stubEnv(key, value);
  vi.stubEnv("DATABASE_URL", "postgresql://synthetic.invalid/never-open");
  vi.stubEnv("ANTHROPIC_BASE_URL", "https://synthetic.invalid/never-call");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "SYNTHETIC_PRIVATE_INHERITED_TOKEN");
  vi.stubEnv("ASSISTANT_ORCHESTRATION", "langgraph");
  responseCode = code;
  if (code === 200) {
    expect(await traceStage3()).toMatchObject({ complete: true, transportAccepted: true, uiVerified: false,
      variants: ["legacy", "langgraph"], messages: 4, paidApiCalls: 0, tokens: null });
  } else await expect(traceStage3()).rejects.toBeDefined();
  expect(bodies.length).toBeGreaterThan(0);
  const exported = bodies.join("\n");
  expect(exported).not.toMatch(/SYNTHETIC_PRIVATE|alice|Example Street|eval-fixture|Claim Unit|Yes, confirm|synthetic-thread|UEVAL2/);
  expect(exported).toContain("propose_claim_property");
  expect(exported).toContain("execute_pending_action");
  expect(exported).toContain("claim_created");
  expect(exported).toContain("delivery_failed");
  expect(exported).toContain("scenario_verified");
  expect(process.env.DATABASE_URL).toBe("postgresql://synthetic.invalid/never-open");
  expect(process.env.ANTHROPIC_BASE_URL).toBe("https://synthetic.invalid/never-call");
  expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe("SYNTHETIC_PRIVATE_INHERITED_TOKEN");
  expect(process.env.ASSISTANT_ORCHESTRATION).toBe("langgraph");
});

it("exports complete readable demo IO only when explicitly requested", async () => {
  for (const [key, value] of Object.entries(configured)) vi.stubEnv(key, value);
  const report = await traceStage3({ showDemoIO: true });
  expect(report).toMatchObject({ complete: true, debugIO: true, realSlackCalls: 0, paidApiCalls: 0 });
  const spans = bodies.flatMap((body) => JSON.parse(body).resourceSpans.flatMap((resource: { scopeSpans: { spans: object[] }[] }) => resource.scopeSpans.flatMap((scope) => scope.spans))) as { attributes: { key: string; value: { stringValue?: string } }[] }[];
  expect(spans).toHaveLength(34);
  for (const span of spans) {
    expect(span.attributes.some((attr) => attr.key === "langfuse.observation.input")).toBe(true);
    expect(span.attributes.some((attr) => attr.key === "langfuse.observation.output")).toBe(true);
  }
  const exported = bodies.join("\n");
  expect(exported).toContain("Claim Unit 4 for me.");
  expect(exported).toContain("Claimed Unit 4.");
  expect(exported).toContain("property_id");
  expect(exported).not.toMatch(/pk-lf-synthetic|sk-lf-synthetic|stage3-loopback-fixture/);
});
