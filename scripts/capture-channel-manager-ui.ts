// Local screenshot runner for the Channel Manager screens (plan task T11).
//
// Starts a disposable loopback PostgreSQL container, applies the migrations,
// seeds synthetic data (dummy names, example.com only, no real contact data),
// serves the real app and captures the four screens at 1440 x 900 and 390 x 844
// into data/tooling/cm-shots/. Nothing is sent to a hosted service.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { chromium } from "@playwright/test";
import { buildApp } from "../src/build-app.ts";
import { hashPassword } from "../src/auth/password.ts";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { InMemoryChannexClient } from "../src/features/channel-manager/channex-client.ts";
import { createChannelManagerFixture } from "../integration/postgres/channel-manager-fixture.ts";
import { startPostgresTestServer } from "./postgres-test-server.ts";

const PASSWORD = "cm-ui-password-1";
const OUT = "data/tooling/cm-shots";

async function applyMigrations(owner: PostgresDatabase): Promise<void> {
  await owner.query("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE staycrew_probe NOLOGIN");
  for (const file of readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort()) {
    await owner.transaction(async (client) => { await client.query(readFileSync(join("supabase/migrations", file), "utf8")); });
  }
}

function day(offset: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function seed(owner: PostgresDatabase): Promise<void> {
  const hash = await hashPassword(PASSWORD);
  await owner.query("INSERT INTO staycrew.users (username, password_hash, role) VALUES ('cm-admin', $1, 'admin'), ('cm-frontdesk', $1, 'frontdesk')", [hash]);
  const fx = createChannelManagerFixture(owner);
  const connected = { connection_status: "connected", channex_property_id: "cx-p1", channex_room_type_id: "cx-r1", channex_rate_plan_id: "cx-rp1" };
  const p1 = await fx.configuredProperty(connected);
  const p2 = await fx.configuredProperty({ ...connected, channex_property_id: "cx-p2", channex_room_type_id: "cx-r2", channex_rate_plan_id: "cx-rp2", connection_status: "sync_error" });
  await fx.configuredProperty();
  const names: [string, string, number, number, string, string][] = [
    ["Booking.com", "Alex Example", 3, 6, "confirmed", "new"],
    ["Airbnb", "Sam Sample", 8, 12, "confirmed", "modified"],
    ["Expedia", "Robin Demo", -4, -1, "cancelled", "cancelled"],
    ["Booking.com", "Jo Placeholder", 4, 7, "confirmed", "new"],
  ];
  for (const [ota, guest, from, to, status, rev] of names) {
    await fx.booking({ property_id: p1, ota_name: ota, guest_name: guest, check_in_date: day(from), check_out_date: day(to), status, last_revision_type: rev, guest_email: "guest@example.com", total_amount: 480 });
  }
  await fx.booking({ property_id: p2, ota_name: "Airbnb", guest_name: "Casey Conflict", check_in_date: day(5), check_out_date: day(8), has_conflict: true });
  await fx.block({ property_id: p1, start_date: day(14), end_date: day(17), kind: "maintenance" });
  await fx.ariDay({ property_id: p1, ari_date: day(2), rate: 210, min_stay_arrival: 2 });
  await fx.ariDay({ property_id: p1, ari_date: day(3), stop_sell: true });
}

async function main(): Promise<void> {
  process.env.SESSION_SECRET ??= randomBytes(32).toString("base64url");
  const server = await startPostgresTestServer();
  const owner = new PostgresDatabase(server.url);
  let runtime: PostgresDatabase | undefined;
  let app: ReturnType<typeof buildApp> | undefined;
  try {
    await applyMigrations(owner);
    await seed(owner);
    const password = randomBytes(24).toString("hex");
    await owner.query(`CREATE ROLE staycrew_cm_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT staycrew_backend TO staycrew_cm_runtime`);
    const runtimeUrl = new URL(server.url);
    runtimeUrl.username = "staycrew_cm_runtime";
    runtimeUrl.password = password;
    runtime = new PostgresDatabase(runtimeUrl.toString());
    await runtime.assertRuntimePrivileges();
    app = buildApp({ db: runtime, channexClient: new InMemoryChannexClient() });
    await app.ready();
    await app.listen({ host: "127.0.0.1", port: 0 });
    const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch();
    const pages = [["bookings", "/cm-bookings.html"], ["calendar", "/cm-calendar.html"], ["properties", "/cm-properties.html"], ["accounts", "/cm-accounts.html"]];
    for (const [label, size] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
      const context = await browser.newContext({ viewport: size });
      const login = await context.request.post(`${url}/login`, { data: { username: "cm-admin", password: PASSWORD } });
      if (login.status() !== 200) throw new Error(`login failed with ${login.status()}`);
      for (const [name, path] of pages) {
        const page = await context.newPage();
        await page.goto(`${url}${path}`, { waitUntil: "networkidle" });
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(OUT, `${name}-${label}.png`), fullPage: false });
        await page.close();
      }
      await context.close();
    }
    await browser.close();
    console.log(`Screenshots written to ${OUT}`);
  } finally {
    if (app) await app.close().catch(() => undefined);
    if (runtime) await runtime.close().catch(() => undefined);
    await owner.close().catch(() => undefined);
    await server.close().catch(() => undefined);
    rmSync(server.directory, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(`Screenshot run failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
});
