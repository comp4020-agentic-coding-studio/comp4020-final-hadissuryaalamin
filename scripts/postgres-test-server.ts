import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PostgresDatabase } from "../src/db/postgres.ts";

export const POSTGRES_TEST_IMAGE = "postgres:17@sha256:223efeb196329b55b3b9a13db144956411dbc18e727e59f681c3e0aede6475cf";

/** Real PostgreSQL, loopback only, tmpfs storage, no persistent Docker volume. */
export async function startPostgresTestServer() {
  const runId = randomUUID();
  const container = `staycrew-pg-test-${runId}`;
  const directory = resolve("data", "postgres-tests", runId);
  mkdirSync(directory, { recursive: true });
  const password = randomBytes(24).toString("hex");
  const envFile = join(directory, "postgres.env");
  writeFileSync(envFile, `POSTGRES_USER=postgres\nPOSTGRES_PASSWORD=${password}\nPOSTGRES_DB=staycrew_test\n`, { mode: 0o600 });
  const docker = (args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  docker(["run", "--detach", "--rm", "--name", container, "--label", "com.staycrew.temporary-test=true",
    "--memory", "512m", "--tmpfs", "/var/lib/postgresql/data:rw,size=268435456",
    "--publish", "127.0.0.1::5432", "--env-file", envFile, POSTGRES_TEST_IMAGE]);
  let database: PostgresDatabase | undefined;
  const close = async () => {
    if (database) { await database.close(); database = undefined; }
    docker(["stop", "--time", "5", container]);
  };
  try {
    const port = docker(["port", container, "5432/tcp"]);
    if (!/^127\.0\.0\.1:\d+$/.test(port)) throw new Error("PostgreSQL test port must be loopback-only");
    const url = `postgresql://postgres:${password}@${port}/staycrew_test`;
    database = new PostgresDatabase(url);
    const deadline = Date.now() + 40_000;
    while (true) {
      try { await database.query("SELECT 1"); break; }
      catch {
        if (Date.now() >= deadline) throw new Error("PostgreSQL test server did not become ready");
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    const version = (await database.query("SHOW server_version")).rows[0].server_version as string;
    writeFileSync(join(directory, "connection.json"), JSON.stringify({ container, url, version }, null, 2) + "\n", { mode: 0o600 });
    return { container, url, version, directory, close };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}
