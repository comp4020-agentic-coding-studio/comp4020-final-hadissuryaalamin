import { createServer } from "node:http";
import { once } from "node:events";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { assertPreviewEnvironment } from "./runtime.ts";

const endpoint = "https://jp.cloud.langfuse.com/api/public/otel/v1/traces";
const syntheticAuth = `Basic ${Buffer.from("pk-lf-synthetic:sk-lf-synthetic").toString("base64")}`;
let localUrl: string | undefined;
const stats = { rejected: 0, timedOut: 0, unsafeHeaders: 0 };
export const faultCollectorStats = () => ({ ...stats });

/** Explicit acceptance package only; no credentials or payloads enter its logs. */
export async function startFaultCollector() {
  assertPreviewEnvironment(process.env);
  if (localUrl) throw new Error("Synthetic collector already started");
  Object.assign(stats, { rejected: 0, timedOut: 0, unsafeHeaders: 0 });
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/fault-traces") { response.writeHead(404).end(); return; }
    if (request.headers.authorization !== syntheticAuth) {
      stats.unsafeHeaders++; response.writeHead(400).end("Synthetic headers required"); return;
    }
    let body = "";
    for await (const chunk of request) {
      body += chunk.toString();
      if (body.length > 1_048_576) { response.writeHead(413).end(); return; }
    }
    const timeout = body.includes("claim_created");
    if (timeout) stats.timedOut++; else stats.rejected++;
    console.info(JSON.stringify({ stage3ExporterFault: timeout ? "timeout" : "rejected", syntheticHeadersOnly: true }));
    if (timeout) {
      // The production SDK's 1s timeout must end this request before the 3s sink limit.
      const timer = setTimeout(() => response.destroy(), 3_000);
      timer.unref(); response.once("close", () => clearTimeout(timer));
    } else response.writeHead(400, { "content-type": "application/json" }).end('{"error":"Synthetic exporter rejection"}');
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Synthetic collector did not start");
  localUrl = `http://127.0.0.1:${address.port}/fault-traces`;
  return { close: async () => {
    server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); localUrl = undefined;
  } };
}

/** Keep the real exporter/timeout settings; replace transport and auth before SDK setup. */
export class PreviewFaultExporter extends OTLPTraceExporter {
  constructor(config: ConstructorParameters<typeof OTLPTraceExporter>[0]) {
    assertPreviewEnvironment(process.env);
    if (Object.entries(process.env).some(([key,value]) => key.startsWith("OTEL_EXPORTER_OTLP") && value)) {
      throw new Error("Inherited exporter configuration rejected");
    }
    if (!localUrl || config?.url !== endpoint) throw new Error("Synthetic exporter requires its loopback collector");
    super({ ...config, url: localUrl, headers: { Authorization: syntheticAuth, "x-langfuse-ingestion-version": "4" } });
  }
}
