import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import assert from "node:assert/strict";
import type { Socket } from "node:net";
import type { FastifyInstance } from "fastify";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { hashPassword } from "../src/auth/password.ts";
import { ingestManifest } from "./ingest-documents.ts";
import { startPostgresTestServer } from "./postgres-test-server.ts";
import { searchManuals } from "../src/rag/search.ts";

const directory = resolve("data/local-rag");
const stateFile = join(directory, "session.json");
const stopFile = join(directory, "stop");

async function main() {
  mkdirSync(directory, { recursive: true });
  if (process.argv.includes("--stop")) {
    if (!existsSync(stateFile)) throw new Error("No local RAG session is active");
    writeFileSync(stopFile, "stop\n");
    console.log("Local RAG shutdown requested.");
    return;
  }
  const settings = parseEnv(readFileSync(join(directory, "anthropic.env"), "utf8"));
  if (!settings.ANTHROPIC_AUTH_TOKEN) throw new Error("Configure data/local-rag/anthropic.env first");
  // Read only answer-provider settings; never inherit hosted database or Slack settings.
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|SLACK_|SEED_ADMIN_|CRON_SECRET$)/.test(key)) delete process.env[key];
  }
  for (const key of ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_MODEL", "ANTHROPIC_BASE_URL"]) {
    if (settings[key]) process.env[key] = settings[key];
  }
  delete process.env.ASSISTANT_TEST_STUB;
  process.env.NODE_ENV = "development";
  process.env.RAG_LOCAL_DEBUG = "1";
  process.env.VERCEL = "1"; // Import the existing app without its public listener.
  process.env.SESSION_SECRET = randomBytes(32).toString("hex");
  process.env.DATABASE_POOL_MAX = "2";
  delete process.env.DATABASE_CA_FILE;
  writeFileSync(stateFile, JSON.stringify({ pid: process.pid, status: "starting" }), { flag: "wx" });
  rmSync(stopFile, { force: true });
  let server: Awaited<ReturnType<typeof startPostgresTestServer>> | undefined;
  let owner: PostgresDatabase | undefined;
  let runtime: PostgresDatabase | undefined;
  let app: FastifyInstance | undefined;
  let stopping = false;
  const sockets = new Set<Socket>();
  process.on("SIGINT", () => { stopping = true; });
  process.on("SIGTERM", () => { stopping = true; });
  try {
    server = await startPostgresTestServer();
    owner = new PostgresDatabase(server.url);
    for (const file of readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort()) {
      await owner.transaction(async (client) => { await client.query(readFileSync(join("supabase/migrations", file), "utf8")); });
    }
    const accounts = [];
    for (const role of ["admin", "cleaner"] as const) {
      const username = `local-${role}`;
      const password = randomBytes(18).toString("base64url");
      const id = (await owner.query("INSERT INTO staycrew.users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id",
        [username, await hashPassword(password), role])).rows[0].id as number;
      if (role === "cleaner") {
        await owner.query("INSERT INTO staycrew.cleaners (user_id) VALUES ($1)", [id]);
        await owner.query("INSERT INTO staycrew.reviews (cleaner_id, stars, period) SELECT $1, 4, to_char(current_date, 'YYYY-MM') FROM generate_series(1, 3)", [id]);
      }
      accounts.push({ username, password, role, id });
    }
    const runtimePassword = randomBytes(24).toString("hex");
    await owner.query(`CREATE ROLE staycrew_local_runtime LOGIN PASSWORD '${runtimePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT staycrew_backend TO staycrew_local_runtime`);
    const runtimeUrl = new URL(server.url);
    runtimeUrl.username = "staycrew_local_runtime";
    runtimeUrl.password = runtimePassword;
    process.env.DATABASE_URL = runtimeUrl.toString();
    const chunks = await ingestManifest(owner, resolve("knowledge/cleaner-sops/manifest.json"));
    await owner.close(); owner = undefined;
    const { db } = await import("../src/db/index.ts");
    assert(db instanceof PostgresDatabase);
    runtime = db;
    await runtime.assertRuntimePrivileges();
    const cleaner = accounts.find((account) => account.role === "cleaner")!;
    const evidence = await searchManuals({ db, userId: cleaner.id, role: "cleaner" }, { query: "Kalau menemukan dompet tamu, harus bagaimana?" });
    assert.equal(evidence.status, "ok");
    assert(evidence.chunks.some((chunk) => chunk.source === "Lost and Found SOP"));
    assert(evidence.chunks.every((chunk) => chunk.scope === "general" && chunk.property_id === null));
    const { buildApp } = await import("../src/build-app.ts");
    const localApp = buildApp({ db });
    app = localApp;
    localApp.server.on("connection", (socket: Socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
    const url = await localApp.listen({ host: "127.0.0.1", port: 8081 });
    writeFileSync(join(directory, "logins.json"), JSON.stringify({ localOnly: true, url, accounts }, null, 2) + "\n", { mode: 0o600 });
    writeFileSync(stateFile, JSON.stringify({ pid: process.pid, status: "ready", url, chunks, container: server.container }, null, 2) + "\n");
    console.log(`Local RAG ready: ${url}; ${chunks} general SOP chunks. Login details: data/local-rag/logins.json`);
    console.log("Live Claude mode: sending chat messages uses the configured Anthropic account. No paid startup requests were made.");
    while (!stopping && !existsSync(stopFile)) await new Promise((done) => setTimeout(done, 500));
  } finally {
    for (const socket of sockets) socket.destroy();
    try { if (app) await app.close(); else await runtime?.close(); }
    finally {
      try { await owner?.close(); await server?.close(); }
      finally { rmSync(stateFile, { force: true }); rmSync(stopFile, { force: true }); }
    }
  }
}

main().catch((error: unknown) => {
  const fileError = error as NodeJS.ErrnoException | null;
  if (fileError?.code === "EEXIST" && fileError.path === stateFile) {
    console.error("Local RAG session already exists: data/local-rag/session.json. If it is running, stop it with node scripts/dev-rag.ts --stop. Otherwise follow docs/guides/local-rag.md to recover the stale session safely.");
    process.exitCode = 1;
    return;
  }
  console.error("Local RAG could not start or shut down cleanly. Check Docker, port 8081 and data/local-rag/anthropic.env. Do not print credential files.");
  process.exitCode = 1;
});
