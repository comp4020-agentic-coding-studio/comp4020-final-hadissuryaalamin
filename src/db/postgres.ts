import { Pool, types, type PoolConfig, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { readFileSync } from "node:fs";
import type Sqlite from "better-sqlite3";
import { AsyncLocalStorage } from "node:async_hooks";
import { attachDatabasePool } from "@vercel/functions";

export type ApplicationDatabase = Sqlite.Database | PostgresDatabase;

/** Transitional bridge for the app's static v1 statements, not arbitrary SQL.
 * Values remain driver parameters; quoted text/comments are never rewritten. */
export function compileApplicationSql(sql: string): string {
  let parameter = 0;
  return sql.replace(/('(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/)|\b(FROM|JOIN|INTO|UPDATE)\s+(users|cleaners|reviews|properties|picks|assistant_usage|tool_access|stock_items|stocktake_sessions|stock_counts|purchase_orders|purchase_order_lines|deliveries|delivery_lines|soiled_linen_reports)\b|\?/gi,
    (token, quoted: string | undefined, operation: string | undefined, table: string | undefined) => {
      if (quoted) return token;
      if (operation && table) return `${operation} staycrew.${table.toLowerCase()}`;
      return `$${++parameter}`;
    });
}

/** Per-pool parsers: avoid changing pg's global parsers for other libraries. */
const valueTypes = {
  getTypeParser(oid: number, format?: "text" | "binary") {
    if (format !== "binary" && oid === 20) return (value: string) => {
      const number = Number(value);
      if (!Number.isSafeInteger(number)) throw new Error("PostgreSQL integer exceeds the application's safe range");
      return number;
    };
    if (format !== "binary" && oid === 1700) return (value: string) => Number(value);
    if (format !== "binary" && oid === 1184) return (value: string) => new Date(value).toISOString();
    return types.getTypeParser(oid, format);
  },
};

export function postgresConfig(connectionString: string, env: NodeJS.ProcessEnv = process.env): PoolConfig {
  let url: URL;
  try { url = new URL(connectionString); }
  catch { throw new Error("Invalid PostgreSQL connection URL"); }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Error("Expected a PostgreSQL connection URL");
  const local = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname);
  // pg connection-string SSL options override an explicit ssl object. Handle
  // TLS here so sslmode=require cannot silently weaken certificate checking.
  for (const key of ["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert"]) url.searchParams.delete(key);
  const max = Number(env.DATABASE_POOL_MAX ?? 2);
  if (!Number.isInteger(max) || max < 1 || max > 20) throw new Error("DATABASE_POOL_MAX must be an integer from 1 to 20");
  // A static module URL lets Vercel trace the public CA and avoids relying on cwd.
  const caFile = env.DATABASE_CA_FILE === "config/certs/supabase-root-2021.crt"
    ? new URL("../../config/certs/supabase-root-2021.crt", import.meta.url)
    : env.DATABASE_CA_FILE;
  return {
    connectionString: url.toString(), max, connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 10_000, allowExitOnIdle: true, application_name: "staycrew",
    ssl: local ? false : { rejectUnauthorized: true, ...(caFile ? { ca: readFileSync(caFile, "utf8") } : {}) },
    types: valueTypes,
  };
}

export class PostgresDatabase {
  readonly pool: Pool;
  private readonly scope = new AsyncLocalStorage<{ client: PoolClient; afterCommit: (() => void)[] }>();
  private savepoint = 0;
  constructor(connectionString: string, env: NodeJS.ProcessEnv = process.env) {
    this.pool = new Pool(postgresConfig(connectionString, env));
    if (env.VERCEL === "1") attachDatabasePool(this.pool);
    this.pool.on("error", () => { console.error("PostgreSQL idle connection failed"); });
  }
  query<T extends QueryResultRow = QueryResultRow>(text: string, values: unknown[] = []): Promise<QueryResult<T>> {
    return (this.scope.getStore()?.client ?? this.pool).query<T>(text, values);
  }
  prepare(sql: string) {
    const text = compileApplicationSql(sql);
    return {
      get: async (...values: unknown[]) => (await this.query(text, values)).rows[0] as unknown,
      all: async (...values: unknown[]) => (await this.query(text, values)).rows as unknown[],
      run: async (...values: unknown[]) => ({ changes: (await this.query(text, values)).rowCount ?? 0 }),
    };
  }
  async assertRuntimePrivileges(): Promise<void> {
    const row = (await this.query(`SELECT r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole,
      has_schema_privilege(current_user, 'staycrew', 'CREATE') AS can_create,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'staycrew' AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owns_tables
      FROM pg_roles r WHERE r.rolname = current_user`)).rows[0];
    if (!row || row.rolsuper || row.rolbypassrls || row.rolcreatedb || row.rolcreaterole || row.can_create || row.owns_tables) {
      throw new Error("DATABASE_URL must use a non-owner runtime role granted staycrew_backend; use owner credentials only for migrations and import");
    }
  }
  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const active = this.scope.getStore();
    if (active) {
      const name = `staycrew_${++this.savepoint}`;
      const hookCount = active.afterCommit.length;
      await active.client.query(`SAVEPOINT ${name}`);
      try {
        const result = await work(active.client);
        await active.client.query(`RELEASE SAVEPOINT ${name}`);
        return result;
      } catch (error) {
        active.afterCommit.length = hookCount;
        await active.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
        await active.client.query(`RELEASE SAVEPOINT ${name}`);
        throw error;
      }
    }
    const client = await this.pool.connect();
    let destroy = false;
    const afterCommit: (() => void)[] = [];
    try {
      await client.query("BEGIN");
      // Transaction-local settings are compatible with Supavisor transaction pooling.
      await client.query("SET LOCAL lock_timeout = '10s'");
      await client.query("SET LOCAL statement_timeout = '30s'");
      const result = await this.scope.run({ client, afterCommit }, () => work(client));
      await client.query("COMMIT");
      for (const notify of afterCommit) { try { notify(); } catch { console.error("Post-commit notification failed"); } }
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => { destroy = true; });
      throw error;
    } finally { client.release(destroy); }
  }
  afterCommit(notify: () => void): void {
    const active = this.scope.getStore();
    if (active) active.afterCommit.push(notify);
    else notify();
  }
  close(): Promise<void> { return this.pool.end(); }
}
