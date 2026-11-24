import fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import { createEvalFixture } from "../../evals/fixtures.ts";
import { createSessionToken } from "../auth/session.ts";
import assistantRoutes from "./assistant.ts";
import { searchManuals } from "../rag/search.ts";

vi.mock("../rag/search.ts", () => ({ searchManuals: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

it("denies source inspection without a signed application session", async () => {
  vi.stubEnv("SESSION_SECRET", "source-inspection-fixture");
  const db = createEvalFixture(); const app = fastify();
  app.register(assistantRoutes, { db });
  try {
    const response = await app.inject({ method: "POST", url: "/api/assistant/sources", payload: { query: "lost property" } });
    expect(response.statusCode).toBe(401);
    expect(searchManuals).not.toHaveBeenCalled();
  } finally { await app.close(); db.close(); }
});

it.each([["ok", 200], ["no_matches", 200], ["forbidden", 403], ["invalid_input", 400], ["unavailable", 503]] as const)(
  "passes the signed caller and search input to the shared scope guard (%s)", async (status, code) => {
    vi.stubEnv("SESSION_SECRET", "source-inspection-fixture");
    const db = createEvalFixture(); const app = fastify();
    app.register(assistantRoutes, { db });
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
