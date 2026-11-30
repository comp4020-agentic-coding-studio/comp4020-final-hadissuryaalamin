import { afterEach, expect, it, vi } from "vitest";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createAssistantTelemetry } from "../../src/assistant/telemetry.ts";
import { PREVIEW_MODEL_TOKEN } from "./model.ts";
import { PREVIEW_PROJECT, PREVIEW_ROLE } from "./runtime.ts";
import { faultCollectorStats, PreviewFaultExporter, startFaultCollector } from "./exporter-fault.ts";

afterEach(() => vi.unstubAllEnvs());
it.each(["proposal_created", "claim_created"] as const)("bounds real exporter failure without repeating business work (%s)", async outcome => {
  for (const [key, value] of Object.entries({ VERCEL: "1", VERCEL_ENV: "preview", ASSISTANT_ORCHESTRATION: "langgraph",
    ASSISTANT_TEST_STUB: "0", SLACK_TEST_STUB: "1", SLACK_BOT_TOKEN: "", ANTHROPIC_API_KEY: "", IMPORT_DATABASE_URL: "", RAG_DATABASE_URL: "",
    ANTHROPIC_AUTH_TOKEN: PREVIEW_MODEL_TOKEN, ANTHROPIC_MODEL: "scripted-replay", ANTHROPIC_BASE_URL: "",
    DATABASE_URL: `postgresql://${PREVIEW_ROLE}.${PREVIEW_PROJECT}:unused@aws-1-ap-southeast-2.pooler.supabase.com:6543/postgres` })) vi.stubEnv(key, value);
  const collector = await startFaultCollector();
  const provider = new TracerProvider({ spanProcessors: [new BatchSpanProcessor({ exporter: new PreviewFaultExporter({
    url: "https://jp.cloud.langfuse.com/api/public/otel/v1/traces", headers: { Authorization: "PRIVATE_MUST_NOT_BE_FORWARDED" }, timeoutMillis: 1_000,
  }), scheduledDelayMillis: 60_000, exportTimeoutMillis: 1_500 })] });
  const telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
  let calls = 0;
  try {
    expect(await telemetry.observe("tool", { toolName: "execute_pending_action" }, scope => {
      calls++; scope.update({ outcome }); return "business result";
    })).toBe("business result");
    const started = Date.now(); await telemetry.flush();
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(calls).toBe(1);
    const stats = faultCollectorStats(); expect(stats.unsafeHeaders).toBe(0);
    expect(outcome === "claim_created" ? stats.timedOut : stats.rejected).toBeGreaterThan(0);
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "x-private=SYNTHETIC_PRIVATE_HEADER");
    expect(() => new PreviewFaultExporter({ url: "https://jp.cloud.langfuse.com/api/public/otel/v1/traces" }))
      .toThrow("Inherited exporter configuration rejected");
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "");
  } finally { await telemetry.shutdown(); await collector.close(); }
});
