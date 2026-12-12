import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { PostgresAccounts } from "../src/auth/postgres.ts";
import { PreferredPropertyPostgres } from "../src/features/preferred-property/postgres.ts";
import { getLeaderboard, getMyStatus } from "../src/features/preferred-property/cleaners/index.ts";
import { getPropertiesList } from "../src/features/preferred-property/properties/index.ts";
import { getReviewsSummary } from "../src/features/preferred-property/reviews/index.ts";
import { getUsageSummary } from "../src/assistant/usage.ts";
import { importSqliteToPostgres } from "./import-sqlite-postgres.ts";
import { startPostgresTestServer, POSTGRES_TEST_IMAGE } from "./postgres-test-server.ts";

/** Local-only rehearsal. Original snapshot stays read-only; container uses tmpfs. */
export async function rehearsePostgresImport(options: {
  source: string; manifest: string; credential?: { username: string; password: string };
}) {
  const server = await startPostgresTestServer();
  const owner = new PostgresDatabase(server.url);
  let runtime: PostgresDatabase | undefined;
  let source: Database.Database | undefined;
  try {
    for (const file of readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort()) {
      await owner.transaction(async (client) => { await client.query(readFileSync(join("supabase/migrations", file), "utf8")); });
    }
    const imported = await importSqliteToPostgres({ ...options, target: owner });
    const password = randomBytes(24).toString("hex");
    await owner.query(`CREATE ROLE staycrew_rehearsal_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT staycrew_backend TO staycrew_rehearsal_runtime`);
    const url = new URL(server.url);
    url.username = "staycrew_rehearsal_runtime";
    url.password = password;
    runtime = new PostgresDatabase(url.toString());
    const repo = new PreferredPropertyPostgres(runtime);
    source = new Database(resolve(options.source), { readonly: true, fileMustExist: true });
    const compare = (actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("PostgreSQL rehearsal query differs from the original snapshot");
    };
    compare(await repo.getLeaderboard(), getLeaderboard(source));
    compare(await repo.getProperties(), getPropertiesList(source));
    compare(await repo.getReviewsSummary(), getReviewsSummary(source));
    compare(await getUsageSummary(runtime), getUsageSummary(source));
    const cleaners = source.prepare("SELECT user_id FROM cleaners ORDER BY user_id").all() as { user_id: number }[];
    for (const cleaner of cleaners) compare(await repo.getMyStatus(cleaner.user_id), getMyStatus(source, cleaner.user_id));
    let credentialCheck = { performed: false, passed: false };
    if (options.credential) {
      const authenticated = await new PostgresAccounts(runtime).authenticate(options.credential.username, options.credential.password);
      if (!authenticated) throw new Error("Known credential did not authenticate after PostgreSQL import");
      credentialCheck = { performed: true, passed: true };
    }
    await runtime.assertRuntimePrivileges();
    return {
      ...imported, postgresVersion: server.version, image: POSTGRES_TEST_IMAGE,
      queryParity: { leaderboard: true, properties: true, reviews: true, usage: true, cleanerProfiles: cleaners.length },
      credentialCheck, unprivilegedRuntime: true,
      target: "Temporary local PostgreSQL, loopback-only, tmpfs; removed after rehearsal",
    };
  } finally {
    source?.close();
    if (runtime) await runtime.close();
    await owner.close();
    await server.close();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: "string" }, manifest: { type: "string" }, report: { type: "string" },
  } });
  if (!values.source || !values.manifest) throw new Error("Usage: pnpm db:rehearse --source <snapshot.db> --manifest <source-manifest.json>");
  const username = process.env.BACKUP_VERIFY_USERNAME;
  const password = process.env.BACKUP_VERIFY_PASSWORD;
  if ((username && !password) || (password && !username)) throw new Error("Configure both private verification credentials or neither");
  const output = values.report ?? join(dirname(resolve(values.source)), "postgres-rehearsal.json");
  if (existsSync(output)) throw new Error("Rehearsal report already exists; choose a new private --report filename");
  const report = await rehearsePostgresImport({ source: values.source, manifest: values.manifest,
    credential: username && password ? { username, password } : undefined });
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify(report, null, 2));
  console.log(`Private rehearsal report: ${output}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error && (error.message.startsWith("Usage:") || error.message.startsWith("Rehearsal report already exists")) ? error.message :
      "Local PostgreSQL rehearsal failed. Check Docker, the verified source manifest, constraints, and private credentials. No hosted database was changed.");
    process.exitCode = 1;
  });
}
