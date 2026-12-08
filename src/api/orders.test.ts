import fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import { createSessionToken, SESSION_COOKIE_NAME } from "../auth/index.ts";
import { createConnection } from "../db/connection.ts";
import { grantTool } from "../tools/access.ts";
import { audit } from "../audit.ts";
import orderRoutes from "./orders.ts";
import stockRoutes from "./stock.ts";

vi.mock("../audit.ts", async (importOriginal) => ({ ...await importOriginal<typeof import("../audit.ts")>(), audit: vi.fn() }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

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

it("only lets an admin create an empty standalone draft", async () => {
  const { app, db, headers } = await world();
  const route = { method: "POST", url: "/api/orders", payload: { supplier: "Local", created_from_session_id: 99 } } as const;
  try {
    expect((await app.inject(route)).statusCode).toBe(401);
    for (const user of [2, 3]) expect((await app.inject({ ...route, headers: headers(user) })).statusCode).toBe(403);
    const created = await app.inject({ ...route, headers: headers(1) });
    expect(created.statusCode).toBe(201);
    expect(created.json().order).toMatchObject({ supplier: "Local", status: "draft", created_from_session_id: null, lines: [] });
    const blank = await app.inject({ method: "POST", url: route.url, headers: headers(1) });
    expect(blank.statusCode).toBe(201);
    expect(blank.json().order.reference).not.toBe(created.json().order.reference);
    expect((await app.inject({ url: route.url, headers: headers(2) })).json().orders).toHaveLength(2);
  } finally { await app.close(); db.close(); }
});

it("returns a conflict when an SR Buddy requests an empty order", async () => {
  const { app, db, headers } = await world();
  vi.stubEnv("SLACK_CHANNEL_ID", "CSTOCK");
  try {
    const created = await app.inject({ method: "POST", url: "/api/orders", headers: headers(1) });
    expect(created.statusCode).toBe(201);
    const { id } = created.json().order;
    const requested = await app.inject({ method: "POST", url: `/api/orders/${id}/request`, headers: headers(2) });
    expect(requested.statusCode).toBe(409);
    expect(requested.json()).toEqual({ error: "This order has nothing in it to request." });
  } finally { await app.close(); db.close(); }
});

it("lets a granted SR Buddy file and list soiled linen reports using their signed-in identity", async () => {
  const { app, db, headers } = await world();
  const route = { method: "POST", url: "/api/soiled-linen", payload: { arrival_date: "2026-12-08", sheet_type: "top", pieces: 2, reported_by: 1 } } as const;
  expect((await app.inject(route)).statusCode).toBe(401);
  expect((await app.inject({ ...route, headers: headers(3) })).statusCode).toBe(403);
  expect((await app.inject({ url: route.url, headers: headers(3) })).statusCode).toBe(403);
  expect((await app.inject({ ...route, headers: headers(2), payload: { ...route.payload, pieces: 0 } })).statusCode).toBe(400);
  const filed = await app.inject({ ...route, headers: headers(2) });
  expect(filed.statusCode).toBe(201);
  expect(filed.json().report).toMatchObject({ reported_by: 2, pieces: 2 });
  expect((await app.inject({ url: route.url, headers: headers(2) })).json()).toEqual({ reports: [filed.json().report] });
  await app.close();
  db.close();
});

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

it("lets admins place orders and granted users receive them", async () => {
  const { app, db, headers } = await world();
  db.exec(`INSERT INTO purchase_orders (id, reference, supplier) VALUES (1, 'ST-1', 'Local');
    INSERT INTO purchase_order_lines (id, order_id, item_id, item_name, counted, requested) VALUES (1, 1, 1, 'Foam', 0, 4);`);
  const place = { method: "PATCH", url: "/api/orders/1", payload: { status: "placed", lines: [{ order_line_id: 1, ordered: 3 }] } } as const;
  expect((await app.inject(place)).statusCode).toBe(401);
  for (const payload of [place.payload, { lines: place.payload.lines }, { status: "cancelled" }]) {
    expect((await app.inject({ ...place, headers: headers(2), payload })).statusCode).toBe(403);
  }
  expect((await app.inject({ ...place, headers: headers(1) })).json()).toMatchObject({ order: { status: "placed", placed_by: 1, outstanding: 3 } });
  const delivery = { method: "POST", url: "/api/orders/1/deliveries", payload: { received_by: 1, lines: [{ order_line_id: 1, quantity: 3 }] } } as const;
  expect((await app.inject(delivery)).statusCode).toBe(401);
  expect((await app.inject({ ...delivery, headers: headers(3) })).statusCode).toBe(403);
  const excess = await app.inject({ ...delivery, headers: headers(2), payload: { lines: [{ order_line_id: 1, quantity: 4 }] } });
  expect(excess.statusCode).toBe(409);
  expect(excess.json()).toEqual({ error: "Only 3 outstanding for Foam." });
  expect(db.prepare("SELECT count(*) AS n FROM deliveries").get()).toEqual({ n: 0 });
  const received = await app.inject({ ...delivery, headers: headers(2) });
  expect(received.statusCode).toBe(201);
  expect(received.json()).toMatchObject({ order: { status: "received", received: 3, outstanding: 0 }, delivery: { received_by: 2 } });
  expect((await app.inject({ url: "/api/orders", headers: headers(3) })).statusCode).toBe(403);
  expect((await app.inject({ url: "/api/orders?status=received", headers: headers(2) })).json()).toMatchObject({ orders: [{ id: 1, status: "received" }] });
  await app.close();
  db.close();
});

it("lets an admin cancel a requested order through PATCH", async () => {
  const { app, db, headers } = await world();
  try {
    db.exec(`INSERT INTO purchase_orders (id, reference, supplier, status, slack_channel, slack_message_ts)
      VALUES (1, 'ST-1', 'Local', 'requested', 'CSTOCK', '1700000000.000001');`);
    const response = await app.inject({ method: "PATCH", url: "/api/orders/1", headers: headers(1), payload: { status: "cancelled" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ order: { status: "cancelled", slack_message_ts: "1700000000.000001" } });
    expect(db.prepare("SELECT status FROM purchase_orders WHERE id = 1").get()).toEqual({ status: "cancelled" });
  } finally { await app.close(); db.close(); }
});

it("audits Slack failure codes on finish, resend and cancellation", async () => {
  const { app, db, headers } = await world();
  vi.stubEnv("SLACK_TEST_STUB", "");
  vi.stubEnv("SLACK_CHANNEL_ID", "CSTOCK");
  vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test-token");
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: false, error: "missing_scope" }))
    .mockResolvedValueOnce(Response.json({ ok: false, error: "channel_not_found" }))
    .mockResolvedValueOnce(Response.json({ ok: false, error: "message_not_found" }));
  vi.stubGlobal("fetch", fetch);
  try {
    const start = await app.inject({ method: "POST", url: "/api/stock/sessions", headers: headers(2), payload: { type: "stock" } });
    const finish = await app.inject({ method: "POST", url: `/api/stock/sessions/${start.json().session.id}/finish`, headers: headers(2) });
    const { id } = finish.json().orders[0];
    expect((await app.inject({ method: "POST", url: `/api/orders/${id}/request`, headers: headers(2) })).statusCode).toBe(502);
    db.prepare("UPDATE purchase_orders SET status = 'requested', slack_channel = 'CSTOCK', slack_message_ts = '1.1' WHERE id = ?").run(id);
    expect((await app.inject({ method: "PATCH", url: `/api/orders/${id}`, headers: headers(1), payload: { status: "cancelled" } })).statusCode).toBe(502);
    for (const [action, code] of [["send-stock-request", "missing_scope"], ["send-stock-request", "channel_not_found"], ["cancel-stock-order", "message_not_found"]]) {
      expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action, outcome: "refused", detail: expect.stringContaining(code) }));
    }
    expect(JSON.stringify(vi.mocked(audit).mock.calls)).not.toContain("xoxb-test-token");
  } finally { await app.close(); db.close(); }
});
