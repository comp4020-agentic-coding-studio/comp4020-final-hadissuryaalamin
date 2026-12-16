import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { startPostgresTestServer } from "./postgres-test-server.ts";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { STOCKTAKE_TABLES } from "../integration/postgres/stocktake-fixture.ts";
import { CM_TABLES } from "../integration/postgres/channel-manager-fixture.ts";
import { IMPORT_TABLES } from "./import-sqlite-postgres.ts";

async function runVitest(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise<number>((complete, reject) => {
    const child = spawn(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", ...args], { env, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => complete(code ?? 1));
  });
}

async function startHttpApp(env: NodeJS.ProcessEnv, log: string): Promise<{ child: ChildProcess; url: string }> {
  const child = spawn(process.execPath, ["src/server.ts"], { env: { ...env, PORT: "0" }, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((complete, reject) => {
    let ready = false;
    let output = "";
    const timeout = setTimeout(() => { child.kill(); reject(new Error("PostgreSQL HTTP app did not start")); }, 30_000);
    const collect = (chunk: Buffer) => {
      appendFileSync(log, chunk);
      if (ready) return;
      output += chunk.toString();
      const match = output.match(/Server listening at http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) { ready = true; clearTimeout(timeout); complete({ child, url: `http://127.0.0.1:${match[1]}` }); }
    };
    child.stdout!.on("data", collect);
    child.stderr!.on("data", collect);
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.once("exit", () => { if (!ready) { clearTimeout(timeout); reject(new Error("PostgreSQL app failed; inspect the private test server log")); } });
  });
}

async function main() {
  const server = await startPostgresTestServer();
  console.log(`PostgreSQL ${server.version}; disposable tmpfs database, loopback-only`);
  try {
    const exitCode = await runVitest(["--config", "vitest.postgres.config.ts", "--reporter=default", "--reporter=json",
      `--outputFile=${join(server.directory, "results.json")}`], { ...process.env, POSTGRES_TEST_URL: server.url });
    process.exitCode = exitCode;
    console.log(`PostgreSQL test report: ${join(server.directory, "results.json")}`);
    if (exitCode !== 0) return;

    const owner = new PostgresDatabase(server.url);
    const password = randomBytes(24).toString("hex");
    try {
      await owner.query("TRUNCATE staycrew.doc_chunks");
      await owner.query(`TRUNCATE ${IMPORT_TABLES.map((table) => `staycrew.${table.name}`).join(", ")} RESTART IDENTITY CASCADE`);
      // The database suites leave Stocktake fixtures behind. Reset the feature
      // tables and its sequences so the HTTP contracts start from a known state.
      await owner.query(`TRUNCATE ${STOCKTAKE_TABLES.map((table) => `staycrew.${table}`).join(", ")} RESTART IDENTITY CASCADE`);
      // The Channel Manager database suites leave cm_* fixtures behind. Reset
      // those tables too so the HTTP contracts start from a known state.
      await owner.query(`TRUNCATE ${CM_TABLES.map((table) => `staycrew.${table}`).join(", ")} RESTART IDENTITY CASCADE`);
      await owner.query("ALTER SEQUENCE staycrew.stocktake_po_number_seq RESTART WITH 1");
      await owner.query("ALTER SEQUENCE staycrew.stocktake_count_line_revision_seq RESTART WITH 1");
      await owner.query(`CREATE ROLE staycrew_http_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT staycrew_backend TO staycrew_http_runtime`);
    } finally { await owner.close(); }
    const runtimeUrl = new URL(server.url);
    runtimeUrl.username = "staycrew_http_runtime";
    runtimeUrl.password = password;
    const env = {
      ...process.env, DATABASE_URL: runtimeUrl.toString(), NODE_ENV: "test", SESSION_SECRET: "postgres-http-fixture-only",
      SEED_ADMIN_USERNAME: "ci-admin", SEED_ADMIN_PASSWORD: "ci-admin-password-1", ASSISTANT_TEST_STUB: "1",
      SLACK_TEST_STUB: "1", SLACK_SIGNING_SECRET: "ci-slack-signing-secret", SLACK_CHANNEL_ID: "CCITEST01",
      CHANNEX_WEBHOOK_SECRET: "ci-channex-webhook-secret", CRON_SECRET: "ci-cron-secret",
    };
    const app = await startHttpApp(env, join(server.directory, "http-server.log"));
    try {
      process.exitCode = await runVitest(["--reporter=default", "--reporter=json", `--outputFile=${join(server.directory, "http-results.json")}`],
        { ...env, APP_URL: app.url });
    } finally {
      const exited = once(app.child, "exit");
      app.child.kill();
      await exited;
    }
  } finally { await server.close(); }
}

main().catch((error: unknown) => {
  console.error(`PostgreSQL checks failed: ${error instanceof Error ? error.message : "unknown test failure"}`);
  process.exitCode = 1;
});
