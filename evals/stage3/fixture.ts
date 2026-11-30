import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createEvalFixture } from "../fixtures.ts";
import { IMPORT_TABLES } from "../../scripts/import-sqlite-postgres.ts";
import { startPostgresTestServer } from "../../scripts/postgres-test-server.ts";
import { ingestManifest } from "../../scripts/ingest-documents.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";

/** Only a newly created, loopback-only Docker server; no caller-supplied database URL. */
export async function createStage3Fixture() {
  const server = await startPostgresTestServer();
  const owner = new PostgresDatabase(server.url);
  const close = async () => { try { await owner.close(); } finally { await server.close(); } };
  try {
    const fixture = createEvalFixture();
    let rows;
    try {
      rows = IMPORT_TABLES.map((table) => ({ ...table,
        rows: fixture.prepare(`SELECT ${table.columns.join(", ")} FROM ${table.name} ORDER BY ${table.key}`).all() as Record<string, unknown>[],
      }));
    } finally { fixture.close(); }
    const password = randomBytes(24).toString("hex");
    const runtimeUrl = new URL(server.url);
    runtimeUrl.username = "staycrew_stage3_runtime"; runtimeUrl.password = password;
    const reset = async () => {
      await owner.transaction(async (client) => {
        // TRUNCATE ... CASCADE would also erase the shared SOP corpus through its property FK.
        await client.query("DELETE FROM staycrew.pending_proposals");
        await client.query("DELETE FROM staycrew.slack_jobs");
        for (const table of [...IMPORT_TABLES].reverse()) await client.query(`DELETE FROM staycrew.${table.name}`);
        for (const table of rows) {
          for (const row of table.rows) {
            await client.query(`INSERT INTO staycrew.${table.name} (${table.columns.join(", ")}) VALUES (${table.columns.map((_, i) => `$${i + 1}`).join(", ")})`, table.columns.map((column) => row[column]));
          }
          if (table.key === "id") {
            const next = Math.max(0, ...table.rows.map((row) => Number(row.id))) + 1;
            await client.query("SELECT setval(pg_get_serial_sequence($1, 'id'), $2, false)", [`staycrew.${table.name}`, next]);
          }
        }
      });
      return new PostgresDatabase(runtimeUrl.toString());
    };
    for (const file of readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort()) {
      await owner.transaction(async (client) => { await client.query(readFileSync(join("supabase/migrations", file), "utf8")); });
    }
    await owner.query(`CREATE ROLE staycrew_stage3_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT staycrew_backend TO staycrew_stage3_runtime`);
    const runtime = await reset();
    try { await runtime.assertRuntimePrivileges(); } finally { await runtime.close(); }
    const chunks = await ingestManifest(owner, "documents/cleaner-sops/manifest.json");
    return { reset, close, chunks };
  } catch (error) { await close(); throw error; }
}
