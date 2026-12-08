import fastify from "fastify";
import type Database from "better-sqlite3";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken, SESSION_COOKIE_NAME } from "../auth/index.ts";
import { createConnection } from "../db/connection.ts";
import { grantTool, hasToolAccess } from "../tools/access.ts";

vi.mock("../realtime/broadcast.ts", () => ({ broadcast: vi.fn(), registerClient: vi.fn() }));
import { broadcast } from "../realtime/broadcast.ts";

vi.mock("../audit.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../audit.ts")>();
  return { ...original, audit: vi.fn() };
});
import { audit } from "../audit.ts";
import toolsRoutes, { requireTool } from "./tools.ts";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret";
});
beforeEach(() => {
  vi.mocked(broadcast).mockClear();
  vi.mocked(audit).mockClear();
});

function buildApp(db: Database.Database) {
  const app = fastify();
  app.register(toolsRoutes, { db });
  // A stand-in for the stock routes Tasks 4+ will guard.
  app.get("/guarded", { preHandler: requireTool(db, "stocktake-delivery") }, async () => ({ ok: true }));
  return app;
}

function cookieFor(userId: number, role: "admin" | "cleaner"): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken({ user_id: userId, role }))}`;
}

function insertUser(db: Database.Database, username: string, role: "admin" | "cleaner"): number {
  const id = Number(db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, 'hash', ?)").run(username, role).lastInsertRowid);
  if (role === "cleaner") db.prepare("INSERT INTO cleaners (user_id, rank) VALUES (?, 'normal')").run(id);
  return id;
}

describe("GET /api/tools", () => {
  it("401s with no session", async () => {
    const app = buildApp(createConnection(":memory:"));
    expect((await app.inject({ method: "GET", url: "/api/tools" })).statusCode).toBe(401);
  });

  it("gives a cleaner without the grant one tool, and two after the admin grants it", async () => {
    const db = createConnection(":memory:");
    const admin = insertUser(db, "boss", "admin");
    const sam = insertUser(db, "sam", "cleaner");
    const app = buildApp(db);
    const asSam = { cookie: cookieFor(sam, "cleaner") };

    const before = await app.inject({ method: "GET", url: "/api/tools", headers: asSam });
    expect(before.json().tools.map((t: { slug: string }) => t.slug)).toEqual(["cleaner-performance"]);

    const put = await app.inject({
      method: "PUT", url: "/api/tools/stocktake-delivery/access",
      headers: { cookie: cookieFor(admin, "admin") }, payload: { user_id: sam, granted: true },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toEqual({ granted: true });

    const after = await app.inject({ method: "GET", url: "/api/tools", headers: asSam });
    expect(after.json().tools.map((t: { slug: string }) => t.slug)).toEqual(["cleaner-performance", "stocktake-delivery"]);
  });

  it("gives an admin both tools", async () => {
    const db = createConnection(":memory:");
    const admin = insertUser(db, "boss", "admin");
    const res = await buildApp(db).inject({ method: "GET", url: "/api/tools", headers: { cookie: cookieFor(admin, "admin") } });
    expect(res.json().tools).toHaveLength(2);
  });

  it.each([
    { role: "cleaner", slugs: ["cleaner-performance"] },
    { role: "admin", slugs: ["cleaner-performance", "stocktake-delivery"] },
  ] as const)("shows only role-based tools to $role when grants are unavailable", async ({ role, slugs }) => {
    const db = createConnection(":memory:");
    const userId = insertUser(db, "user", role);
    db.exec("DROP TABLE tool_access");
    const app = buildApp(db);
    try {
      await app.ready();
      const warn = vi.spyOn(app.log, "warn");
      const res = await app.inject({ url: "/api/tools", headers: { cookie: cookieFor(userId, role) } });
      expect(res.statusCode).toBe(200);
      expect(res.json().tools.map((tool: { slug: string }) => tool.slug)).toEqual(slugs);
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), expect.stringMatching(/grants/i));
    } finally { await app.close(); db.close(); }
  });
});

describe("PUT /api/tools/:slug/access", () => {
  it("403s a cleaner with a legible message and leaves the grant unchanged", async () => {
    const db = createConnection(":memory:");
    const sam = insertUser(db, "sam", "cleaner");
    const res = await buildApp(db).inject({
      method: "PUT", url: "/api/tools/stocktake-delivery/access",
      headers: { cookie: cookieFor(sam, "cleaner") }, payload: { user_id: sam, granted: true },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBeTruthy();
    expect(await hasToolAccess(db, sam, "stocktake-delivery")).toBe(false);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("401s with no session", async () => {
    const res = await buildApp(createConnection(":memory:")).inject({
      method: "PUT", url: "/api/tools/stocktake-delivery/access", payload: { user_id: 1, granted: true },
    });
    expect(res.statusCode).toBe(401);
  });

  it("revokes a grant, and broadcasts tool-access on each change", async () => {
    const db = createConnection(":memory:");
    const admin = insertUser(db, "boss", "admin");
    const sam = insertUser(db, "sam", "cleaner");
    await grantTool(db, sam, "stocktake-delivery", "sr_buddy");
    const res = await buildApp(db).inject({
      method: "PUT", url: "/api/tools/stocktake-delivery/access",
      headers: { cookie: cookieFor(admin, "admin") }, payload: { user_id: sam, granted: false },
    });
    expect(res.json()).toEqual({ granted: false });
    expect(await hasToolAccess(db, sam, "stocktake-delivery")).toBe(false);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: "tool-access" }));
  });

  it.each([
    ["unknown tool", "/api/tools/nope/access", { user_id: 1, granted: true }, 404],
    ["a tool with no grants", "/api/tools/cleaner-performance/access", { user_id: 1, granted: true }, 400],
    ["a bad body", "/api/tools/stocktake-delivery/access", { user_id: "x", granted: "yes" }, 400],
    ["an unknown person", "/api/tools/stocktake-delivery/access", { user_id: 999, granted: true }, 404],
  ])("refuses %s with a message", async (_name, url, payload, status) => {
    const db = createConnection(":memory:");
    const admin = insertUser(db, "boss", "admin");
    const res = await buildApp(db).inject({ method: "PUT", url, headers: { cookie: cookieFor(admin, "admin") }, payload });
    expect(res.statusCode).toBe(status);
    expect(res.json().error).toBeTruthy();
  });
});

describe("requireTool", () => {
  it("401s with no session", async () => {
    const res = await buildApp(createConnection(":memory:")).inject({ method: "GET", url: "/guarded" });
    expect(res.statusCode).toBe(401);
  });

  it("403s a cleaner without the grant, with a message", async () => {
    const db = createConnection(":memory:");
    const sam = insertUser(db, "sam", "cleaner");
    const res = await buildApp(db).inject({ method: "GET", url: "/guarded", headers: { cookie: cookieFor(sam, "cleaner") } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatch(/access/i);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      actor: "sam", action: "GET /guarded", outcome: "refused", detail: "needs access to stocktake-delivery",
    }));
  });

  it("fails closed: a failing access lookup ends 500 and never reaches the handler", async () => {
    const db = createConnection(":memory:");
    const sam = insertUser(db, "sam", "cleaner");
    db.exec("DROP TABLE tool_access");
    const reached = vi.fn(async () => ({ ok: true }));
    const app = fastify();
    app.get("/guarded", { preHandler: requireTool(db, "stocktake-delivery") }, reached);
    const res = await app.inject({ method: "GET", url: "/guarded", headers: { cookie: cookieFor(sam, "cleaner") } });
    expect(res.statusCode).toBe(500);
    expect(reached).not.toHaveBeenCalled();
  });

  it("lets a grant holder and an admin through", async () => {
    const db = createConnection(":memory:");
    const sam = insertUser(db, "sam", "cleaner");
    const admin = insertUser(db, "boss", "admin");
    await grantTool(db, sam, "stocktake-delivery", "sr_buddy");
    const app = buildApp(db);
    expect((await app.inject({ method: "GET", url: "/guarded", headers: { cookie: cookieFor(sam, "cleaner") } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/guarded", headers: { cookie: cookieFor(admin, "admin") } })).statusCode).toBe(200);
  });
});
