import fastify, { type FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnection } from "../db/connection.ts";
import {
  buildClearSessionCookieHeader,
  createSessionToken,
  readSessionCookie,
  resolveCurrentSession,
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from "../auth/index.ts";
import type { Role } from "../db/types.ts";
import assistantRoutes from "./routes.ts";
import { runAssistant } from "./client.ts";
import { searchManuals } from "../rag/search.ts";

vi.mock("./client.ts", () => ({
  runAssistant: vi.fn(),
}));
vi.mock("../rag/search.ts", () => ({
  searchManuals: vi.fn(),
}));

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret";
});

beforeEach(() => {
  vi.mocked(runAssistant).mockClear();
  vi.mocked(searchManuals).mockReset();
  vi.mocked(searchManuals).mockResolvedValue({ status: "invalid_input", message: "fixture", chunks: [] });
});

// Every test opens its own throwaway `:memory:` DB (migrate() runs as part
// of createConnection(), see task 001's src/db/schema.test.ts) and a fresh
// Fastify instance registered with this task's routes — no real HTTP server
// or shared state between tests. runAssistant is mocked throughout: never a
// real Anthropic call.
//
// The harness mirrors build-app.ts's onRequest hook so the shared role guard
// reads the current database identity, not the role in the signed cookie.
function buildApp(db: Database.Database): FastifyInstance {
  const app = fastify();
  app.addHook("onRequest", async (request, reply) => {
    const token = readSessionCookie(request.headers.cookie);
    if (!token) return;
    const payload = verifySessionToken(token);
    if (!payload) return;
    const session = await resolveCurrentSession(db, payload);
    if (session) request.session = session;
    else {
      request.sessionInvalid = true;
      reply.header("set-cookie", buildClearSessionCookieHeader());
    }
  });
  app.register(assistantRoutes, { db });
  return app;
}

function cookieHeader(userId: number, role: Role): string {
  const token = createSessionToken({ user_id: userId, role });
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
}

function insertUser(db: Database.Database, username: string, role: Role): number {
  const result = db
    .prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)")
    .run(username, "hash", role);
  return Number(result.lastInsertRowid);
}

/** The legacy SQLite schema only allows Admin/Cleaner; PostgreSQL owns the Stocktake roles. */
function insertStocktakeUser(db: Database.Database, username: string, role: "storekeeper" | "purchasing" | "frontdesk"): number {
  db.pragma("ignore_check_constraints = ON");
  try {
    return insertUser(db, username, role);
  } finally {
    db.pragma("ignore_check_constraints = OFF");
  }
}

function insertCleaner(db: Database.Database, username: string, rank: "legend" | "awesome" | "normal" = "normal"): number {
  const userId = insertUser(db, username, "cleaner");
  db.prepare("INSERT INTO cleaners (user_id, rank) VALUES (?, ?)").run(userId, rank);
  return userId;
}

describe("POST /api/assistant", () => {
  it("401s with no session cookie", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      payload: { message: "hi" },
    });
    expect(res.statusCode).toBe(401);
    expect(runAssistant).not.toHaveBeenCalled();
  });

  it.each(["/api/assistant", "/api/assistant/sources"])(
    "401s malformed raw JSON without a session on %s before body parsing",
    async (url) => {
      const db = createConnection(":memory:");
      const app = buildApp(db);
      try {
        const res = await app.inject({
          method: "POST",
          url,
          headers: { "content-type": "application/json" },
          payload: '{"message":',
        });
        expect(res.statusCode).toBe(401);
        expect(runAssistant).not.toHaveBeenCalled();
        expect(searchManuals).not.toHaveBeenCalled();
      } finally { await app.close(); db.close(); }
    },
  );

  it.each(["/api/assistant", "/api/assistant/sources"])(
    "400s malformed raw JSON for an allowed caller on %s after the guard passes",
    async (url) => {
      const db = createConnection(":memory:");
      const app = buildApp(db);
      const adminId = insertUser(db, `malformed-admin-${url.includes("sources") ? "sources" : "chat"}`, "admin");
      try {
        const res = await app.inject({
          method: "POST",
          url,
          headers: { cookie: cookieHeader(adminId, "admin"), "content-type": "application/json" },
          payload: '{"message":',
        });
        expect(res.statusCode).toBe(400);
        expect(runAssistant).not.toHaveBeenCalled();
        expect(searchManuals).not.toHaveBeenCalled();
      } finally { await app.close(); db.close(); }
    },
  );

  it.each(["/api/assistant", "/api/assistant/sources"])("clears a deleted user's cookie on %s", async (url) => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const userId = insertCleaner(db, "deleted-cleaner");
    const cookie = cookieHeader(userId, "cleaner");
    db.prepare("DELETE FROM cleaners WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);

    const res = await app.inject({
      method: "POST",
      url,
      headers: { cookie },
      payload: { message: "What is the check-out cleaning procedure?" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["set-cookie"]).toContain(`${SESSION_COOKIE_NAME}=;`);
    expect(res.headers["set-cookie"]).toContain("Max-Age=0");
    expect(runAssistant).not.toHaveBeenCalled();
  });

  it("400s a missing message", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-1");
    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(runAssistant).not.toHaveBeenCalled();
  });

  it("400s a non-string message", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-2");
    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { message: 42 },
    });
    expect(res.statusCode).toBe(400);
    expect(runAssistant).not.toHaveBeenCalled();
  });

  it("400s a message that is empty after trim", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-3");
    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { message: "   " },
    });
    expect(res.statusCode).toBe(400);
    expect(runAssistant).not.toHaveBeenCalled();
  });

  it("400s a message over 2000 characters", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-4");
    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { message: "a".repeat(2001) },
    });
    expect(res.statusCode).toBe(400);
    expect(runAssistant).not.toHaveBeenCalled();
  });

  it.each([true, false])("uses the stored cleaner role (has cleaner profile: %s)", async (hasProfile) => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = hasProfile ? insertCleaner(db, "cleaner-5") : insertUser(db, "cleaner-5", "cleaner");
    vi.mocked(runAssistant).mockResolvedValue("you are rank normal");

    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(cleanerId, hasProfile ? "cleaner" : "admin") },
      payload: { message: "what's my rank?" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ reply: "you are rank normal" });
    expect(runAssistant).toHaveBeenCalledWith("what's my rank?", {
      db,
      role: "cleaner",
      userId: cleanerId,
    }, undefined, expect.any(Function));
  });

  it("200s with { reply } on success, scoped to role admin (no cleaner row)", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const adminId = insertUser(db, "admin-1", "admin");
    vi.mocked(runAssistant).mockResolvedValue("5 reviews this period");

    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(adminId, "admin") },
      payload: { message: "how many reviews this period?" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ reply: "5 reviews this period" });
    expect(runAssistant).toHaveBeenCalledWith("how many reviews this period?", {
      db,
      role: "admin",
      userId: adminId,
    }, undefined, expect.any(Function));
  });

  it("passes a valid file field through to runAssistant as ctx.attachedFile", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const adminId = insertUser(db, "admin-2", "admin");
    vi.mocked(runAssistant).mockResolvedValue("parsed 3 rows");

    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(adminId, "admin") },
      payload: {
        message: "create these cleaners",
        file: { name: "cleaners.csv", content: "username,password\nalice,pw1\n" },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(runAssistant).toHaveBeenCalledWith("create these cleaners", {
      db,
      role: "admin",
      userId: adminId,
      attachedFile: { name: "cleaners.csv", content: "username,password\nalice,pw1\n" },
    }, undefined, expect.any(Function));
  });

  it("400s a file with non-string name or content", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const adminId = insertUser(db, "admin-3", "admin");

    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(adminId, "admin") },
      payload: { message: "create these cleaners", file: { name: 42, content: "a,b\n" } },
    });
    expect(res.statusCode).toBe(400);
    expect(runAssistant).not.toHaveBeenCalled();
  });

  it("400s a file whose content exceeds 256KB with a legible error", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const adminId = insertUser(db, "admin-4", "admin");

    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(adminId, "admin") },
      payload: { message: "create these cleaners", file: { name: "big.csv", content: "a".repeat(262145) } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "file is too large (max 256KB)" });
    expect(runAssistant).not.toHaveBeenCalled();
  });

  it("with no file field, ctx.attachedFile is undefined (unchanged behavior)", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-7");
    vi.mocked(runAssistant).mockResolvedValue("ok");

    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { message: "hello" },
    });
    expect(res.statusCode).toBe(200);
    expect(runAssistant).toHaveBeenCalledWith("hello", {
      db,
      role: "cleaner",
      userId: cleanerId,
    }, undefined, expect.any(Function));
    const ctxArg = vi.mocked(runAssistant).mock.calls[0][1];
    expect(ctxArg.attachedFile).toBeUndefined();
  });

  it("502s with { error } when runAssistant throws", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-6");
    vi.mocked(runAssistant).mockRejectedValue(new Error("Could not reach the assistant right now."));

    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { message: "hello" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "Could not reach the assistant right now." });
  });
});

describe("Stocktake roles stay outside the Assistant surface", () => {
  for (const role of ["storekeeper", "purchasing", "frontdesk"] as const) {
    it.each([
      ["valid JSON", { message: "hello" }],
      ["an empty object", {}],
      ["invalid fields", { message: 42 }],
    ])(`403s a ${role} on chat for %s before validating the payload`, async (label, payload) => {
      const db = createConnection(":memory:");
      const app = buildApp(db);
      // The cookie claims Admin; the current database row decides the role.
      const userId = insertStocktakeUser(db, `assistant-${role}-${label.replaceAll(" ", "-")}`, role);

      const res = await app.inject({
        method: "POST",
        url: "/api/assistant",
        headers: { cookie: cookieHeader(userId, "admin") },
        payload,
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "Forbidden" });
      expect(runAssistant).not.toHaveBeenCalled();
      expect(searchManuals).not.toHaveBeenCalled();
      await app.close();
      db.close();
    });

    it.each([
      ["valid JSON", { query: "cleaning" }],
      ["an empty object", {}],
      ["invalid fields", { property_id: "not-a-number" }],
    ])(`403s a ${role} on source inspection for %s before validating the payload`, async (label, payload) => {
      const db = createConnection(":memory:");
      const app = buildApp(db);
      const userId = insertStocktakeUser(db, `sources-${role}-${label.replaceAll(" ", "-")}`, role);

      const res = await app.inject({
        method: "POST",
        url: "/api/assistant/sources",
        headers: { cookie: cookieHeader(userId, "admin") },
        payload,
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "Forbidden" });
      expect(searchManuals).not.toHaveBeenCalled();
      expect(runAssistant).not.toHaveBeenCalled();
      await app.close();
      db.close();
    });

    it.each(["/api/assistant", "/api/assistant/sources"])(
      `403s a ${role} on %s when the raw JSON body is malformed`,
      async (url) => {
        const db = createConnection(":memory:");
        const app = buildApp(db);
        // The cookie claims Admin; the current database row decides the role.
        const userId = insertStocktakeUser(db, `malformed-${role}-${url.includes("sources") ? "sources" : "chat"}`, role);

        const res = await app.inject({
          method: "POST",
          url,
          headers: { cookie: cookieHeader(userId, "admin"), "content-type": "application/json" },
          payload: '{"message":',
        });
        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "Forbidden" });
        expect(runAssistant).not.toHaveBeenCalled();
        expect(searchManuals).not.toHaveBeenCalled();
        await app.close();
        db.close();
      },
    );
  }
});

it("returns cited source metadata separately from the web reply", async () => {
  const db = createConnection(":memory:");
  const app = buildApp(db);
  const userId = insertCleaner(db, "source-reader");
  const sources = [{ id: 7, source: "Lost and Found SOP", fictional: true, chunk_text: "Notify the Admin promptly." }];
  vi.mocked(runAssistant).mockImplementationOnce(async (_message, _ctx, _history, onSources) => {
    onSources?.(sources);
    return "Notify the Admin.";
  });
  try {
    const res = await app.inject({ method: "POST", url: "/api/assistant", headers: { cookie: cookieHeader(userId, "cleaner") }, payload: { message: "I found a wallet." } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ reply: "Notify the Admin.", sources });
  } finally { await app.close(); db.close(); }
});

describe("POST /api/assistant — history", () => {
  async function post(db: Database.Database, payload: unknown) {
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, `h-${Math.random()}`);
    vi.mocked(runAssistant).mockResolvedValue("ok");
    const res = await app.inject({
      method: "POST",
      url: "/api/assistant",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: payload as Record<string, unknown>,
    });
    return { res, cleanerId };
  }

  it("passes valid history through as the third argument", async () => {
    const db = createConnection(":memory:");
    const history = [
      { role: "user", text: "who is top?" },
      { role: "assistant", text: "Alice." },
    ];
    const { res } = await post(db, { message: "and Bob?", history });
    expect(res.statusCode).toBe(200);
    expect(vi.mocked(runAssistant).mock.calls[0][2]).toEqual(history);
  });

  it("keeps only the last 20 turns", async () => {
    const db = createConnection(":memory:");
    const history = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `t${i}` }));
    await post(db, { message: "next", history });
    const sent = vi.mocked(runAssistant).mock.calls[0][2] as { text: string }[];
    expect(sent).toHaveLength(20);
    expect(sent[0].text).toBe("t10");
  });

  it("400s history that isn't a list of {role: user|assistant, text}", async () => {
    const db = createConnection(":memory:");
    for (const history of ["nope", [{ role: "system", text: "x" }], [{ role: "user", text: 5 }]]) {
      const { res } = await post(db, { message: "hi", history });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("history is not valid");
    }
  });

  it("400s a history turn longer than 4000 characters", async () => {
    const db = createConnection(":memory:");
    const { res } = await post(db, { message: "hi", history: [{ role: "user", text: "x".repeat(4001) }] });
    expect(res.statusCode).toBe(400);
  });

  it("with no history field, the third argument is undefined", async () => {
    const db = createConnection(":memory:");
    await post(db, { message: "hi" });
    expect(vi.mocked(runAssistant).mock.calls[0][2]).toBeUndefined();
  });
});
