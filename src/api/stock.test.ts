import fastify from "fastify";
import type Database from "better-sqlite3";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken, SESSION_COOKIE_NAME } from "../auth/index.ts";
import { createConnection } from "../db/connection.ts";
import { grantTool } from "../tools/access.ts";

vi.mock("../realtime/broadcast.ts", () => ({ broadcast: vi.fn(), registerClient: vi.fn() }));
import { broadcast } from "../realtime/broadcast.ts";

vi.mock("../audit.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../audit.ts")>();
  return { ...original, audit: vi.fn() };
});
import { audit } from "../audit.ts";
import stockRoutes from "./stock.ts";

beforeAll(() => { process.env.SESSION_SECRET = "test-secret"; });
beforeEach(() => { vi.mocked(broadcast).mockClear(); vi.mocked(audit).mockClear(); });

function buildApp(db: Database.Database) {
  const app = fastify();
  app.register(stockRoutes, { db });
  return app;
}
const cookieFor = (userId: number, role: "admin" | "cleaner") =>
  ({ cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken({ user_id: userId, role }))}` });

function insertUser(db: Database.Database, username: string, role: "admin" | "cleaner"): number {
  const id = Number(db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, 'hash', ?)").run(username, role).lastInsertRowid);
  if (role === "cleaner") db.prepare("INSERT INTO cleaners (user_id, rank) VALUES (?, 'normal')").run(id);
  return id;
}

function world() {
  const db = createConnection(":memory:");
  const admin = insertUser(db, "boss", "admin");
  const buddy = insertUser(db, "sam", "cleaner");
  const outsider = insertUser(db, "kim", "cleaner");
  return { db, app: buildApp(db), admin, buddy, outsider, granted: grantTool(db, buddy, "stocktake-delivery", "sr_buddy") };
}

describe("GET /api/stock/items", () => {
  it("401s with no session", async () => {
    const { app } = world();
    expect((await app.inject({ method: "GET", url: "/api/stock/items" })).statusCode).toBe(401);
  });

  it("403s an account with no grant, with a message", async () => {
    const { app, outsider } = world();
    const res = await app.inject({ method: "GET", url: "/api/stock/items", headers: cookieFor(outsider, "cleaner") });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatch(/access/i);
  });

  it("lets a granted SR Buddy list, filtered by type and category", async () => {
    const { app, admin, buddy, granted } = world();
    await granted;
    for (const payload of [
      { name: "Toilet paper", category: "Consumables", par: 40 },
      { name: "Bath towel", category: "Capital Linen", par: 100, par_unit: "bundles" },
    ]) await app.inject({ method: "POST", url: "/api/stock/items", headers: cookieFor(admin, "admin"), payload });
    const all = await app.inject({ method: "GET", url: "/api/stock/items", headers: cookieFor(buddy, "cleaner") });
    expect(all.statusCode).toBe(200);
    expect(all.json().items).toHaveLength(2);
    const linen = await app.inject({ method: "GET", url: "/api/stock/items?type=capital_linen", headers: cookieFor(buddy, "cleaner") });
    expect(linen.json().items.map((i: { name: string }) => i.name)).toEqual(["Bath towel"]);
    const cat = await app.inject({ method: "GET", url: "/api/stock/items?category=Consumables", headers: cookieFor(buddy, "cleaner") });
    expect(cat.json().items.map((i: { name: string }) => i.name)).toEqual(["Toilet paper"]);
  });

  it("400s an unknown type", async () => {
    const { app, admin } = world();
    const res = await app.inject({ method: "GET", url: "/api/stock/items?type=nope", headers: cookieFor(admin, "admin") });
    expect(res.statusCode).toBe(400);
  });

  it("400s repeated category filters with a message", async () => {
    const { app, admin } = world();
    const res = await app.inject({ url: "/api/stock/items?category=Cleaning&category=Consumables", headers: cookieFor(admin, "admin") });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/category/i);
  });

  it("shows retired items only to someone who asks for them", async () => {
    const { app, admin } = world();
    const made = await app.inject({ method: "POST", url: "/api/stock/items", headers: cookieFor(admin, "admin"), payload: { name: "Old mop", category: "Cleaning" } });
    await app.inject({ method: "PATCH", url: `/api/stock/items/${made.json().id}`, headers: cookieFor(admin, "admin"), payload: { active: false } });
    expect((await app.inject({ method: "GET", url: "/api/stock/items", headers: cookieFor(admin, "admin") })).json().items).toEqual([]);
    expect((await app.inject({ method: "GET", url: "/api/stock/items?include_inactive=true", headers: cookieFor(admin, "admin") })).json().items).toHaveLength(1);
  });
});

describe("stock session routes", () => {
  it("returns the Sydney schedule and its linen cut-off to the page", async () => {
    const { app, admin, db } = world();
    const headers = cookieFor(admin, "admin");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const [time, schedule] of [
        ["2026-12-07T23:59:00Z", { type: "capital_linen", before: "11 am" }],
        ["2026-12-08T00:00:00Z", null],
        ["2026-12-10T00:00:00Z", { type: "stock" }],
        ["2026-12-11T00:00:00Z", null],
      ] as const) {
        vi.setSystemTime(new Date(time));
        expect((await app.inject({ url: "/api/stock/sessions/current?type=stock", headers })).json()).toMatchObject({ schedule });
      }
    } finally { vi.useRealTimers(); await app.close(); db.close(); }
  });

  it("lets a granted SR Buddy start a stock count on an unscheduled Sydney Friday", async () => {
    const { app, db, buddy, granted } = world();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-11T00:00:00Z"));
      await granted;
      const headers = cookieFor(buddy, "cleaner");
      const started = await app.inject({ method: "POST", url: "/api/stock/sessions", headers, payload: { type: "stock" } });
      expect(started.statusCode).toBe(201);
      const current = await app.inject({ url: "/api/stock/sessions/current?type=stock", headers });
      expect(current.statusCode).toBe(200);
      expect(current.json()).toMatchObject({
        schedule: null,
        session: { id: started.json().session.id, type: "stock", status: "open" },
      });
    } finally { vi.useRealTimers(); await app.close(); db.close(); }
  });

  it.each([
    { method: "POST", url: "/api/stock/sessions" },
    { method: "GET", url: "/api/stock/sessions/current?type=stock" },
    { method: "GET", url: "/api/stock/shortfall?type=stock" },
    { method: "PUT", url: "/api/stock/sessions/1/counts" },
    { method: "POST", url: "/api/stock/sessions/1/finish" },
  ] as const)("protects $method $url", async (route) => {
    const { app, outsider } = world();
    expect((await app.inject(route)).statusCode).toBe(401);
    expect((await app.inject({ ...route, headers: cookieFor(outsider, "cleaner") })).statusCode).toBe(403);
  });

  it("returns no shortfall when the selected type has no finished session", async () => {
    const { app, admin } = world();
    const headers = cookieFor(admin, "admin");
    await app.inject({ method: "POST", url: "/api/stock/sessions", headers, payload: { type: "stock" } });
    expect((await app.inject({ url: "/api/stock/shortfall?type=stock", headers })).json()).toEqual({ session_id: null, shortfall: [] });
    expect((await app.inject({ url: "/api/stock/shortfall?type=nope", headers })).statusCode).toBe(400);
  });

  it("uses the signed-in counter, names a conflicting session and returns corrected counts", async () => {
    const { app, db, admin, buddy, granted } = world();
    await granted;
    const itemId = db.prepare("INSERT INTO stock_items (name, category, stocktake_type) VALUES ('Handwash', 'Cleaning', 'stock')").run().lastInsertRowid;
    const headers = cookieFor(buddy, "cleaner");
    const start = { method: "POST", url: "/api/stock/sessions", headers, payload: { type: "stock", counted_by: admin, name: "Someone else" } } as const;
    const opened = await app.inject(start);
    expect(opened.statusCode).toBe(201);
    const session = opened.json().session;
    expect(session).toMatchObject({ counted_by: buddy, type: "stock", status: "open" });
    expect(session).not.toHaveProperty("name");
    const conflict = await app.inject(start);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ error: expect.stringContaining(`#${session.id}`), session: { id: session.id } });

    for (const quantity of [3, 0]) {
      const saved = await app.inject({ method: "PUT", url: `/api/stock/sessions/${session.id}/counts`, headers, payload: { item_id: itemId, quantity } });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().count).toMatchObject({ quantity });
    }
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "save-stock-count", outcome: "ok" }));
    expect(vi.mocked(broadcast).mock.calls.filter(([event]) => event.type === "stock-count")).toHaveLength(2);
    const current = await app.inject({ url: "/api/stock/sessions/current?type=stock", headers });
    expect(current.json().session.counts).toEqual([expect.objectContaining({ item_id: itemId, quantity: 0 })]);
    expect((await app.inject({ url: "/api/stock/sessions/current?type=capital_linen", headers })).json()).toMatchObject({ session: null });
  });

  it("rejects an invalid count and a mismatched item without broadcasting a save", async () => {
    const { app, db, admin } = world();
    const headers = cookieFor(admin, "admin");
    const itemId = db.prepare("INSERT INTO stock_items (name, category, stocktake_type) VALUES ('Towel', 'Capital Linen', 'capital_linen')").run().lastInsertRowid;
    const opened = await app.inject({ method: "POST", url: "/api/stock/sessions", headers, payload: { type: "stock" } });
    const url = `/api/stock/sessions/${opened.json().session.id}/counts`;
    for (const quantity of [-1, 1.5, "2", 2_147_483_648, 2]) {
      const res = await app.inject({ method: "PUT", url, headers, payload: { item_id: itemId, quantity } });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBeTruthy();
    }
    expect(broadcast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "stock-count" }));
  });
});

describe("POST /api/stock/items", () => {
  it("403s an SR Buddy who is not an admin, and writes nothing", async () => {
    const { app, db, buddy, granted } = world();
    await granted;
    const res = await app.inject({ method: "POST", url: "/api/stock/items", headers: cookieFor(buddy, "cleaner"), payload: { name: "Mop", category: "Cleaning" } });
    expect(res.statusCode).toBe(403);
    expect(db.prepare("SELECT count(*) AS n FROM stock_items").get()).toEqual({ n: 0 });
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("403s a cleaner with no grant", async () => {
    const { app, outsider } = world();
    const res = await app.inject({ method: "POST", url: "/api/stock/items", headers: cookieFor(outsider, "cleaner"), payload: { name: "Mop", category: "Cleaning" } });
    expect(res.statusCode).toBe(403);
  });

  it("creates for an admin with 201, audits and broadcasts stock-items", async () => {
    const { app, admin } = world();
    const res = await app.inject({ method: "POST", url: "/api/stock/items", headers: cookieFor(admin, "admin"), payload: { name: "Mop", category: "Cleaning", par: 6 } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: "Mop", par: 6, active: true, stocktake_type: "stock" });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "create-stock-item", outcome: "ok", via: "web" }));
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: "stock-items" }));
  });

  it.each([
    ["a blank name", { name: " ", category: "Cleaning" }],
    ["a negative par", { name: "Mop", category: "Cleaning", par: -2 }],
    ["a fractional par", { name: "Mop", category: "Cleaning", par: 2.5 }],
    ["a par above the ceiling", { name: "Mop", category: "Cleaning", par: 1e12 }],
    ["no body", undefined],
  ])("400s %s with a message, audits the refusal, and does not broadcast", async (_l, payload) => {
    const { app, admin } = world();
    const res = await app.inject({ method: "POST", url: "/api/stock/items", headers: cookieFor(admin, "admin"), payload });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBeTruthy();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: "refused" }));
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/stock/items/:id", () => {
  async function made() {
    const w = world();
    const res = await w.app.inject({ method: "POST", url: "/api/stock/items", headers: cookieFor(w.admin, "admin"), payload: { name: "Mop", category: "Cleaning", par: 6 } });
    vi.mocked(broadcast).mockClear(); vi.mocked(audit).mockClear();
    return { ...w, id: res.json().id as number };
  }

  it("403s an SR Buddy who is not an admin", async () => {
    const { app, buddy, granted, id } = await made();
    await granted;
    const res = await app.inject({ method: "PATCH", url: `/api/stock/items/${id}`, headers: cookieFor(buddy, "cleaner"), payload: { par: 1 } });
    expect(res.statusCode).toBe(403);
  });

  it("updates, can clear par to null, audits and broadcasts", async () => {
    const { app, admin, id } = await made();
    const res = await app.inject({ method: "PATCH", url: `/api/stock/items/${id}`, headers: cookieFor(admin, "admin"), payload: { par: null, supplier: "Bunnings" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ par: null, supplier: "Bunnings", name: "Mop" });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "edit-stock-item", outcome: "ok" }));
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: "stock-items" }));
  });

  it.each([["fractional", 2.5], ["above the ceiling", 1_000_001], ["huge", 1e12]])("400s a %s par and keeps the old one", async (_l, par) => {
    const { app, admin, id } = await made();
    const res = await app.inject({ method: "PATCH", url: `/api/stock/items/${id}`, headers: cookieFor(admin, "admin"), payload: { par } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBeTruthy();
    expect(broadcast).not.toHaveBeenCalled();
    const list = await app.inject({ method: "GET", url: "/api/stock/items", headers: cookieFor(admin, "admin") });
    expect(list.json().items[0].par).toBe(6);
  });

  it("round-trips a Capital Linen par of 100 bundles", async () => {
    const { app, admin } = await made();
    const res = await app.inject({ method: "POST", url: "/api/stock/items", headers: cookieFor(admin, "admin"), payload: { name: "Sheets", category: "Capital Linen", par: 100, par_unit: "bundles" } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ par: 100, par_unit: "bundles", stocktake_type: "capital_linen" });
  });

  it("400s a negative par, 404s a missing item, 400s a bad id", async () => {
    const { app, admin, id } = await made();
    const as = cookieFor(admin, "admin");
    expect((await app.inject({ method: "PATCH", url: `/api/stock/items/${id}`, headers: as, payload: { par: -1 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: "/api/stock/items/9999", headers: as, payload: { par: 1 } })).statusCode).toBe(404);
    expect((await app.inject({ method: "PATCH", url: "/api/stock/items/abc", headers: as, payload: { par: 1 } })).statusCode).toBe(400);
    expect(broadcast).not.toHaveBeenCalled();
  });
});
