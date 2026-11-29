import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";

export const LANGFUSE_TOKYO = "https://jp.cloud.langfuse.com";

/** No global provider or automatic instrumentation. Only explicit StayCrew observations. */
export function createCloudTelemetryProvider(env: NodeJS.ProcessEnv = process.env): TracerProvider | undefined {
  if (env.ASSISTANT_TELEMETRY !== "1" || env.LANGFUSE_BASE_URL !== LANGFUSE_TOKYO ||
    !/^pk-lf-[A-Za-z0-9-]+$/.test(env.LANGFUSE_PUBLIC_KEY ?? "") ||
    !/^sk-lf-[A-Za-z0-9-]+$/.test(env.LANGFUSE_SECRET_KEY ?? "")) return undefined;
  // The official exporter merges OTLP environment headers and TLS options with its config.
  // Refuse inherited OTLP configuration rather than forwarding unrelated credentials.
  if ([...Object.entries(process.env), ...Object.entries(env)].some(([key, value]) => key.startsWith("OTEL_EXPORTER_OTLP") && value)) return undefined;
  try {
    const exporter = new OTLPTraceExporter({
      url: `${LANGFUSE_TOKYO}/api/public/otel/v1/traces`,
      headers: {
        Authorization: `Basic ${Buffer.from(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`).toString("base64")}`,
        "x-langfuse-ingestion-version": "4",
      },
      timeoutMillis: 1_000,
      concurrencyLimit: 1,
    });
    return new TracerProvider({
      resource: resourceFromAttributes({ "service.name": "staycrew" }),
      spanProcessors: [new BatchSpanProcessor({ exporter, scheduledDelayMillis: 60_000,
        maxQueueSize: 256, maxExportBatchSize: 64, exportTimeoutMillis: 1_500 })],
    });
  } catch { return undefined; }
}
