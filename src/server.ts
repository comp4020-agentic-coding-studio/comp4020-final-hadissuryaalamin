// Runtime entry point shared by Node/Docker and the Vercel Fastify preset.
import "fastify";
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { buildApp } from "./build-app.ts";
import { createCloudTelemetryProvider } from "./assistant/cloud-telemetry.ts";
import { createAssistantTelemetry } from "./assistant/telemetry.ts";
import { seedAdminIfMissing } from "./auth/index.ts";
import { db } from "./db/index.ts";
import { PostgresDatabase } from "./db/postgres.ts";
import { createHostedImageStorage, hostedImageStorageConfigFromEnv } from "./features/stocktake/storage.ts";
import { HttpChannexClient } from "./features/channel-manager/channex-client.ts";

if (!process.env.SESSION_SECRET) {
  if (process.env.DATABASE_URL || process.env.VERCEL === "1") throw new Error("SESSION_SECRET must be configured for persistent deployments");
  process.env.SESSION_SECRET = randomBytes(32).toString("base64url");
}

const cloudProvider = createCloudTelemetryProvider();
// Private Stocktake image storage is configured only by the hosting
// environment (design §8). Without it the photo routes return 503.
const imageStorageConfig = hostedImageStorageConfigFromEnv();
// The Channex HTTP client is created only when the server-only API key is
// configured; without it, Channex-backed routes answer 503 channex_unconfigured.
const channexClient = process.env.CHANNEX_API_KEY
  ? new HttpChannexClient({
      apiKey: process.env.CHANNEX_API_KEY,
      baseUrl: process.env.CHANNEX_BASE_URL,
      appUrl: process.env.CHANNEX_APP_URL,
    })
  : undefined;
const app = buildApp({
  db,
  telemetry: cloudProvider ? createAssistantTelemetry(cloudProvider) : undefined,
  imageStorage: imageStorageConfig ? createHostedImageStorage(imageStorageConfig) : undefined,
  channexClient,
});
let initialized: Promise<void> | undefined;

function initialize(): Promise<void> {
  // Concurrent first requests must share privilege checks, seeding, and route setup.
  return initialized ??= (async () => {
    if (db instanceof PostgresDatabase) await db.assertRuntimePrivileges();
    await seedAdminIfMissing(db);
    await app.ready();
  })().catch((error: unknown) => { initialized = undefined; throw error; });
}

export default async function handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  await initialize();
  app.server.emit("request", request, response);
}

async function main(): Promise<void> {
  await initialize();
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ host: "0.0.0.0", port });
}

if (process.env.VERCEL !== "1") main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
