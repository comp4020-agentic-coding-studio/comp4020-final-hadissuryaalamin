import fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import { createSessionToken, SESSION_COOKIE_NAME } from "../auth/index.ts";
import { createConnection } from "../db/connection.ts";
import { grantTool } from "../tools/access.ts";
import orderRoutes from "./orders.ts";
import stockRoutes from "./stock.ts";

afterEach(() => vi.unstubAllEnvs());

async function world() {
  vi.stubEnv("SLACK_TEST_STUB", "1");
  vi.stubEnv("SESSION_SECRET", "orders-test-fixture");
  const db = createConnection(":memory:");
  db.exec(`INSERT INTO users (id, username, password_hash, role) VALUES
    (1, 'admin', 'hash', 'admin'), (2, 'buddy', 'hash', 'cleaner'), (3, 'outsider', 'hash', 'cleaner');
    INSERT INTO stock_items (id, name, category, stocktake_type, par) VALUES (1, 'Foam', 'Cleaning', 'stock', 4);`);
  await grantTool(db, 2, "stocktake-delivery", "sr_buddy");
  const app = fastify();
  app.register(stockRoutes, { db });
  app.register(orderRoutes, { db });
  const headers = (id: number) => ({ cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken({ user_id: id, role: id === 1 ? "admin" : "cleaner" }))}` });
  return { app, db, headers };
}

it("returns a draft when Slack is unavailable and allows a granted user to resend", async () => {
  const { app, db, headers } = await world();
  vi.stubEnv("SLACK_CHANNEL_ID", "");
  const start = await app.inject({ method: "POST", url: "/api/stock/sessions", headers: headers(2), payload: { type: "stock" } });
  const finish = await app.inject({ method: "POST", url: `/api/stock/sessions/${start.json().session.id}/finish`, headers: headers(2) });
  expect(finish.statusCode).toBe(200);
  expect(finish.json()).toMatchObject({ message: expect.stringContaining("drafts"), orders: [{ status: "draft" }] });
  const route = { method: "POST", url: `/api/orders/${finish.json().orders[0].id}/request` } as const;
  expect((await app.inject(route)).statusCode).toBe(401);
  expect((await app.inject({ ...route, headers: headers(3) })).statusCode).toBe(403);
  vi.stubEnv("SLACK_CHANNEL_ID", "CSTOCK");
  const retry = await app.inject({ ...route, headers: headers(2) });
  expect(retry.statusCode).toBe(200);
  expect(retry.json()).toMatchObject({ ok: true, order: { status: "requested", requested_by: 2, slack_message_ts: expect.any(String) } });
  await app.close();
  db.close();
});
