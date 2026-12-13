// Local browser runner for the Stocktake screens (task T31a).
//
// It starts a disposable loopback PostgreSQL container, applies the migrations,
// seeds synthetic data, and serves the real application with in-memory image
// storage. `--serve` keeps that app running and prints one login per role so the
// owner can look at the pages by hand. Without it, the Playwright smoke test
// runs against the same app. A hosted address is refused: these tests create
// and change records.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { buildApp } from "../src/build-app.ts";
import { hashPassword } from "../src/auth/password.ts";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { createInMemoryImageStorage } from "../src/features/stocktake/storage.ts";
import { startPostgresTestServer } from "./postgres-test-server.ts";

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]", "::1"];
const PASSWORD = "stocktake-ui-password-1";
const ACCOUNTS = [
  { role: "admin", username: "ui-admin" },
  { role: "storekeeper", username: "ui-storekeeper" },
  { role: "purchasing", username: "ui-purchasing" },
  { role: "cleaner", username: "ui-cleaner" },
];

function refuseHostedTarget(): void {
  for (const name of ["APP_URL", "BASE_URL", "STOCKTAKE_UI_URL", "DATABASE_URL", "POSTGRES_TEST_URL"]) {
    const value = process.env[name];
    if (!value) continue;
    let host: string;
    try { host = new URL(value).hostname; }
    catch { throw new Error(`${name} is not a valid URL`); }
    if (!LOOPBACK.includes(host)) throw new Error(`Stocktake browser tests refuse a hosted address (${name})`);
  }
}

async function applyMigrations(owner: PostgresDatabase): Promise<void> {
  await owner.query("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE staycrew_probe NOLOGIN");
  for (const file of readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort()) {
    await owner.transaction(async (client) => {
      await client.query(readFileSync(join("supabase/migrations", file), "utf8"));
    });
  }
}

async function seedSyntheticData(owner: PostgresDatabase): Promise<void> {
  const passwordHash = await hashPassword(PASSWORD);
  for (const account of ACCOUNTS) {
    await owner.query("INSERT INTO staycrew.users (username, password_hash, role) VALUES ($1, $2, $3)",
      [account.username, passwordHash, account.role]);
  }

  const supplierIds: number[] = [];
  for (let n = 1; n <= 30; n++) {
    const capital = n === 1;
    const row = await owner.query(
      `INSERT INTO staycrew.stocktake_suppliers (code, name, order_days, cover_day, cover_pct)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [capital ? "CAP-LINEN" : `SUP-${String(n).padStart(2, "0")}`,
        capital ? "Capital Linen" : `Synthetic supplier ${n}`,
        capital ? [1, 2, 3, 4, 5, 6, 7] : [1, 4], capital ? 4 : null, capital ? 10 : 0],
    );
    supplierIds.push(Number(row.rows[0].id));
  }

  const categoryIds: number[] = [];
  for (let n = 1; n <= 8; n++) {
    const row = await owner.query("INSERT INTO staycrew.stocktake_categories (name) VALUES ($1) RETURNING id",
      [`Synthetic category ${n}`]);
    categoryIds.push(Number(row.rows[0].id));
  }

  const frequencies = ["daily", "twice_weekly", "weekly", "monthly"];
  const itemIds: number[] = [];
  for (let n = 1; n <= 232; n++) {
    const row = await owner.query(
      `INSERT INTO staycrew.stocktake_items
         (import_key, name, category_id, count_unit, par, supplier_id, purchase_price, count_frequency, high_to_pct, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 15, true) RETURNING id`,
      [`SYN-${String(n).padStart(4, "0")}`, `Synthetic item ${n}`, categoryIds[(n - 1) % 8], "each",
        n % 10 === 0 ? null : 10 + (n % 40), n % 7 === 0 ? null : supplierIds[(n - 1) % 30],
        n % 5 === 0 ? null : 1.5 + (n % 10), frequencies[(n - 1) % 4]],
    );
    itemIds.push(Number(row.rows[0].id));
  }

  // A pending No-supplier request gives the orders screens their read-only
  // state on every weekday. Its count is discarded so it never blocks the
  // regular count the browser suite starts.
  const admin = await owner.query("SELECT id FROM staycrew.users WHERE username = 'ui-admin'");
  const seededCount = await owner.query(
    `INSERT INTO staycrew.stocktake_counts (count_date, kind, status, started_by)
     VALUES (CURRENT_DATE - 1, 'regular', 'discarded', $1) RETURNING id`,
    [admin.rows[0].id],
  );
  const seededRequest = await owner.query(
    `INSERT INTO staycrew.stocktake_requests (po_number, supplier_id, status, count_id)
     VALUES (NULL, NULL, 'pending', $1) RETURNING id`,
    [seededCount.rows[0].id],
  );
  await owner.query(
    `INSERT INTO staycrew.stocktake_request_lines
       (request_id, item_id, requested, name, count_unit, price, source_count_id,
        shelf, storage, incoming, par, high_to_pct, cover_pct, effective_par)
     VALUES ($1, $2, 5, 'Synthetic item 7', 'each', NULL, $3, 0, 0, 0, 17, 15, 0, 20)`,
    [seededRequest.rows[0].id, itemIds[6], seededCount.rows[0].id],
  );
}

async function main(): Promise<void> {
  refuseHostedTarget();
  // The disposable app signs its own session cookies; no hosted secret is used.
  process.env.SESSION_SECRET ??= randomBytes(32).toString("base64url");
  const server = await startPostgresTestServer();
  const owner = new PostgresDatabase(server.url);
  let runtime: PostgresDatabase | undefined;
  let app: ReturnType<typeof buildApp> | undefined;
  try {
    await applyMigrations(owner);
    await seedSyntheticData(owner);

    const password = randomBytes(24).toString("hex");
    await owner.query(`CREATE ROLE staycrew_ui_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT staycrew_backend TO staycrew_ui_runtime`);
    const runtimeUrl = new URL(server.url);
    runtimeUrl.username = "staycrew_ui_runtime";
    runtimeUrl.password = password;
    runtime = new PostgresDatabase(runtimeUrl.toString());
    await runtime.assertRuntimePrivileges();

    app = buildApp({ db: runtime, imageStorage: createInMemoryImageStorage() });
    await app.ready();
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}`;

    console.log(`Stocktake UI app: ${url}`);
    for (const account of ACCOUNTS) console.log(`  ${account.role}: ${account.username} / ${PASSWORD}`);

    if (process.argv.includes("--serve")) {
      console.log("Serving until Ctrl+C. The database is removed on exit.");
      await new Promise<void>((complete) => {
        process.once("SIGINT", complete);
        process.once("SIGTERM", complete);
      });
      return;
    }

    const accounts = ACCOUNTS.map((account) => ({ ...account, password: PASSWORD }));
    const child = spawn(process.execPath, [resolve("node_modules/@playwright/test/cli.js"), "test",
      "--config", "playwright.stocktake.config.ts"], {
      env: { ...process.env, STOCKTAKE_UI_URL: url, STOCKTAKE_UI_ACCOUNTS: JSON.stringify(accounts) },
      stdio: "inherit",
    });
    process.exitCode = await new Promise<number>((complete, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => complete(code ?? 1));
    });
  } finally {
    if (app) await app.close().catch(() => undefined);
    if (runtime) await runtime.close().catch(() => undefined);
    await owner.close().catch(() => undefined);
    await server.close().catch(() => undefined);
    rmSync(server.directory, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(`Stocktake UI runner failed: ${error instanceof Error ? error.message : "unknown failure"}`);
  process.exitCode = 1;
});
