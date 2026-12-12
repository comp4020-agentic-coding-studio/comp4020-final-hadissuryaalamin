import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { PostgresDatabase } from "../../src/db/postgres.ts";

declare module "vitest" {
  export interface ProvidedContext {
    postgresOwnerUrl: string;
    postgresRuntimeUrl: string;
  }
}

// One disposable database per run: apply the migrations and create every role
// here, once, so no test file repeats that work or races another suite.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const url = process.env.POSTGRES_TEST_URL;
  if (!url) throw new Error("Run pnpm check:postgres to provision an isolated test database");
  const target = new URL(url);
  if (target.hostname !== "127.0.0.1" || target.pathname !== "/staycrew_test") {
    throw new Error("PostgreSQL checks require the dedicated loopback staycrew_test database");
  }

  const owner = new PostgresDatabase(url);
  try {
    await owner.query("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE staycrew_probe NOLOGIN");
    for (const file of readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort()) {
      await owner.transaction(async (client) => {
        await client.query(readFileSync(join("supabase/migrations", file), "utf8"));
      });
    }
    const password = randomBytes(24).toString("hex");
    await owner.query(`CREATE ROLE staycrew_test_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT staycrew_backend TO staycrew_test_runtime`);
    const runtime = new URL(url);
    runtime.username = "staycrew_test_runtime";
    runtime.password = password;
    project.provide("postgresOwnerUrl", url);
    project.provide("postgresRuntimeUrl", runtime.toString());
  } finally {
    await owner.close();
  }

  return async () => undefined;
}
