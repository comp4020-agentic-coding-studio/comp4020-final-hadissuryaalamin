import fastify, { type FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { createEvalFixture } from "../../evals/fixtures.ts";
import {
  buildClearSessionCookieHeader,
  createSessionToken,
  readSessionCookie,
  resolveCurrentSession,
  verifySessionToken,
} from "../auth/index.ts";
import assistantRoutes from "./routes.ts";
import { searchManuals } from "../rag/search.ts";

vi.mock("../rag/search.ts", () => ({ searchManuals: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

/** Mirrors build-app.ts's onRequest hook so the guard sees the current database identity. */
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

it("denies source inspection without a signed application session", async () => {
  vi.stubEnv("SESSION_SECRET", "source-inspection-fixture");
  const db = createEvalFixture(); const app = buildApp(db);
  try {
    const response = await app.inject({ method: "POST", url: "/api/assistant/sources", payload: { query: "lost property" } });
    expect(response.statusCode).toBe(401);
    expect(searchManuals).not.toHaveBeenCalled();
  } finally { await app.close(); db.close(); }
});

it.each([["ok", 200], ["no_matches", 200], ["forbidden", 403], ["invalid_input", 400], ["unavailable", 503]] as const)(
  "passes the signed caller and search input to the shared scope guard (%s)", async (status, code) => {
    vi.stubEnv("SESSION_SECRET", "source-inspection-fixture");
    const db = createEvalFixture(); const app = buildApp(db);
    const result = { status, message: "Source inspection fixture", chunks: [] };
    vi.mocked(searchManuals).mockResolvedValue(result);
    try {
      const response = await app.inject({ method: "POST", url: "/api/assistant/sources",
        headers: { cookie: `session=${createSessionToken({ user_id: 4, role: "cleaner" })}` },
        payload: { query: "lost property", role: "admin", userId: 1 } });
      expect(response.statusCode).toBe(code);
      expect(response.json()).toEqual(result);
      expect(searchManuals).toHaveBeenCalledWith({ db, userId: 4, role: "cleaner" }, { query: "lost property", role: "admin", userId: 1 });
      expect(db.prepare("SELECT count(*) AS count FROM assistant_usage").get()).toEqual({ count: 0 });
    } finally { await app.close(); db.close(); }
  },
);
