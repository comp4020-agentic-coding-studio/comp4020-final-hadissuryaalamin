import fastify, { type FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnection } from "../../db/connection.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../auth/session.ts";
import type { Role } from "../../db/types.ts";
import cleanerRoutes from "./routes.ts";
import { claimProperty, releaseProperty } from "./claims/index.ts";
import { broadcast } from "../../realtime/broadcast.ts";

vi.mock("../../realtime/broadcast.ts", () => ({
  broadcast: vi.fn(),
}));

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret";
});

beforeEach(() => {
  vi.mocked(broadcast).mockClear();
});

// Every test opens its own throwaway `:memory:` DB (migrate() runs as part
// of createConnection(), see task 001's src/db/schema.test.ts) and a fresh
// Fastify instance registered with this task's routes — no real HTTP server
// or shared state between tests.
function buildApp(db: Database.Database): FastifyInstance {
  const app = fastify();
  app.register(cleanerRoutes, { db });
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

function insertCleaner(db: Database.Database, username: string, rank: "legend" | "awesome" | "normal" = "normal"): number {
  const userId = insertUser(db, username, "cleaner");
  db.prepare("INSERT INTO cleaners (user_id, rank) VALUES (?, ?)").run(userId, rank);
  return userId;
}

function insertProperty(db: Database.Database, name: string): number {
  const result = db
    .prepare("INSERT INTO properties (name, address) VALUES (?, ?)")
    .run(name, "1 Example St");
  return Number(result.lastInsertRowid);
}

describe("GET /api/me", () => {
  it("401s with no session cookie", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const res = await app.inject({ method: "GET", url: "/api/me" });
    expect(res.statusCode).toBe(401);
  });

  it("404s for a logged-in user with no cleaners row (e.g. admin)", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const adminId = insertUser(db, "admin-1", "admin");
    const res = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: cookieHeader(adminId, "admin") },
    });
    expect(res.statusCode).toBe(404);
  });

  it("returns username, rank, score (null under 5 reviews), empty picks, and full cap as slots_remaining", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-1", "awesome");

    const res = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      username: "cleaner-1",
      rank: "awesome",
      score: null,
      picks: [],
      slots_remaining: 3,
    });
  });

  it("reflects slots-remaining correctly after a claim", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-2", "awesome");
    const propertyId = insertProperty(db, "Sunset Villa");

    const claim = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { property_id: propertyId },
    });
    expect(claim.statusCode).toBe(201);

    const me = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
    });
    const body = me.json();
    expect(body.slots_remaining).toBe(2);
    expect(body.picks).toEqual([{ id: expect.any(Number), property_id: propertyId, slot: 1 }]);
  });
});

describe("POST /api/picks", () => {
  it("rejects an admin session with 403", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const adminId = insertUser(db, "admin-2", "admin");
    const propertyId = insertProperty(db, "Hilltop House");

    const res = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(adminId, "admin") },
      payload: { property_id: propertyId },
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects (400) a claim when the cleaner has no free slot", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-3", "normal"); // cap 0
    const propertyId = insertProperty(db, "Lakeside Cabin");

    const res = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { property_id: propertyId },
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects (400) a claim once the rank's cap is already used", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-4", "awesome"); // cap 3
    const p1 = insertProperty(db, "P1");
    const p2 = insertProperty(db, "P2");
    const p3 = insertProperty(db, "P3");
    const p4 = insertProperty(db, "P4");
    const cookie = cookieHeader(cleanerId, "cleaner");

    for (const propertyId of [p1, p2, p3]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/picks",
        headers: { cookie },
        payload: { property_id: propertyId },
      });
      expect(res.statusCode).toBe(201);
    }

    const overCap = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie },
      payload: { property_id: p4 },
    });
    expect(overCap.statusCode).toBe(400);
  });

  it("assigns ascending free slot numbers", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-5", "legend"); // cap 5
    const cookie = cookieHeader(cleanerId, "cleaner");

    const first = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie },
      payload: { property_id: insertProperty(db, "A") },
    });
    const second = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie },
      payload: { property_id: insertProperty(db, "B") },
    });
    expect(first.json().slot).toBe(1);
    expect(second.json().slot).toBe(2);
  });

  it("gets 409 when a second cleaner races a claim on an already-taken property", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerA = insertCleaner(db, "cleaner-6a", "awesome");
    const cleanerB = insertCleaner(db, "cleaner-6b", "awesome");
    const propertyId = insertProperty(db, "Contested Villa");

    const first = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(cleanerA, "cleaner") },
      payload: { property_id: propertyId },
    });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(cleanerB, "cleaner") },
      payload: { property_id: propertyId },
    });
    expect(second.statusCode).toBe(409);

    // The race winner's claim broadcasts; the race loser's 409 must stay silent.
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith({
      type: "pick:claimed",
      payload: { property_id: propertyId },
    });
  });

  it("broadcasts pick:claimed with the property_id on a successful claim", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-12", "awesome");
    const propertyId = insertProperty(db, "Broadcast House");

    const res = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { property_id: propertyId },
    });
    expect(res.statusCode).toBe(201);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith({
      type: "pick:claimed",
      payload: { property_id: propertyId },
    });
  });

  it("400s a missing/invalid property_id", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-7", "legend");

    const res = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });

  it("404s a property_id that doesn't exist", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-8", "legend");

    const res = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { property_id: 9999 },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("DELETE /api/picks/:id", () => {
  it("lets a cleaner delete their own pick", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-9", "awesome");
    const propertyId = insertProperty(db, "Own Pick House");
    const cookie = cookieHeader(cleanerId, "cleaner");

    const claim = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie },
      payload: { property_id: propertyId },
    });
    const pickId = claim.json().id;

    vi.mocked(broadcast).mockClear(); // isolate release assertion from the claim's own broadcast
    const del = await app.inject({ method: "DELETE", url: `/api/picks/${pickId}`, headers: { cookie } });
    expect(del.statusCode).toBe(204);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith({
      type: "pick:released",
      payload: { property_id: propertyId },
    });

    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.json().slots_remaining).toBe(3);
  });

  it("403s a cleaner deleting another cleaner's pick", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const owner = insertCleaner(db, "cleaner-10a", "awesome");
    const other = insertCleaner(db, "cleaner-10b", "awesome");
    const propertyId = insertProperty(db, "Not Yours House");

    const claim = await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(owner, "cleaner") },
      payload: { property_id: propertyId },
    });
    const pickId = claim.json().id;

    const del = await app.inject({
      method: "DELETE",
      url: `/api/picks/${pickId}`,
      headers: { cookie: cookieHeader(other, "cleaner") },
    });
    expect(del.statusCode).toBe(403);
  });

  it("404s deleting a pick that doesn't exist", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "cleaner-11", "awesome");

    const del = await app.inject({
      method: "DELETE",
      url: "/api/picks/9999",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
    });
    expect(del.statusCode).toBe(404);
  });
});

describe("GET /api/leaderboard", () => {
  it("401s with no session", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const res = await app.inject({ method: "GET", url: "/api/leaderboard" });
    expect(res.statusCode).toBe(401);
  });

  it("is readable by any logged-in role and lists rank + score per cleaner", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const adminId = insertUser(db, "admin-3", "admin");
    const legendId = insertCleaner(db, "legend-1", "legend");
    const normalId = insertCleaner(db, "normal-1", "normal");

    const res = await app.inject({
      method: "GET",
      url: "/api/leaderboard",
      headers: { cookie: cookieHeader(adminId, "admin") },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { cleaner_id: number; rank: string; score: number | null }[];
    const byId = new Map(body.map((e) => [e.cleaner_id, e]));
    expect(byId.get(legendId)?.rank).toBe("legend");
    expect(byId.get(normalId)?.rank).toBe("normal");
    // legend (better tier) sorts ahead of normal.
    expect(body.findIndex((e) => e.cleaner_id === legendId)).toBeLessThan(
      body.findIndex((e) => e.cleaner_id === normalId),
    );
  });
});

describe("GET /api/properties", () => {
  it("401s with no session", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const res = await app.inject({ method: "GET", url: "/api/properties" });
    expect(res.statusCode).toBe(401);
  });

  it("lists properties with owner username when claimed, else null", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const cleanerId = insertCleaner(db, "owner-cleaner", "awesome");
    const claimed = insertProperty(db, "Claimed Place");
    const unclaimed = insertProperty(db, "Unclaimed Place");

    await app.inject({
      method: "POST",
      url: "/api/picks",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
      payload: { property_id: claimed },
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/properties",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
    });
    const body = res.json() as { id: number; owner: string | null }[];
    const byId = new Map(body.map((p) => [p.id, p.owner]));
    expect(byId.get(claimed)).toBe("owner-cleaner");
    expect(byId.get(unclaimed)).toBeNull();
  });
});

describe("claimProperty", () => {
  it("returns forbidden when the user has no cleaner row", () => {
    const db = createConnection(":memory:");
    const adminId = insertUser(db, "admin-claim", "admin");
    const propertyId = insertProperty(db, "No Cleaner Row House");

    const result = claimProperty(db, adminId, propertyId);
    expect(result).toEqual({ ok: false, reason: "forbidden" });
  });

  it("returns property-not-found for a missing property", () => {
    const db = createConnection(":memory:");
    const cleanerId = insertCleaner(db, "claim-fn-1", "legend");

    const result = claimProperty(db, cleanerId, 9999);
    expect(result).toEqual({ ok: false, reason: "property-not-found" });
  });

  it("returns no-free-slot once the rank's cap is used", () => {
    const db = createConnection(":memory:");
    const cleanerId = insertCleaner(db, "claim-fn-2", "normal"); // cap 0
    const propertyId = insertProperty(db, "Cap Zero House");

    const result = claimProperty(db, cleanerId, propertyId);
    expect(result).toEqual({ ok: false, reason: "no-free-slot" });
  });

  it("returns already-claimed when the property has a pick", () => {
    const db = createConnection(":memory:");
    const owner = insertCleaner(db, "claim-fn-3a", "awesome");
    const other = insertCleaner(db, "claim-fn-3b", "awesome");
    const propertyId = insertProperty(db, "Already Claimed House");

    expect(claimProperty(db, owner, propertyId).ok).toBe(true);
    const result = claimProperty(db, other, propertyId);
    expect(result).toEqual({ ok: false, reason: "already-claimed" });
  });

  it("returns ok with the pick row and broadcasts on success", () => {
    const db = createConnection(":memory:");
    const cleanerId = insertCleaner(db, "claim-fn-4", "awesome");
    const propertyId = insertProperty(db, "Success House");

    const result = claimProperty(db, cleanerId, propertyId);
    expect(result).toEqual({
      ok: true,
      pick: { id: expect.any(Number), cleaner_id: cleanerId, property_id: propertyId, slot: 1 },
    });
    expect(broadcast).toHaveBeenCalledWith({ type: "pick:claimed", payload: { property_id: propertyId } });
  });
});

describe("releaseProperty", () => {
  it("returns not-found for a missing pick", () => {
    const db = createConnection(":memory:");
    const cleanerId = insertCleaner(db, "release-fn-1", "awesome");

    const result = releaseProperty(db, cleanerId, 9999);
    expect(result).toEqual({ ok: false, reason: "not-found" });
  });

  it("returns forbidden when the pick belongs to another cleaner", () => {
    const db = createConnection(":memory:");
    const owner = insertCleaner(db, "release-fn-2a", "awesome");
    const other = insertCleaner(db, "release-fn-2b", "awesome");
    const propertyId = insertProperty(db, "Not Yours Fn House");
    const claim = claimProperty(db, owner, propertyId);
    if (!claim.ok) throw new Error("expected claim to succeed");

    const result = releaseProperty(db, other, claim.pick.id);
    expect(result).toEqual({ ok: false, reason: "forbidden" });
  });

  it("returns ok with the pick row and broadcasts on success", () => {
    const db = createConnection(":memory:");
    const cleanerId = insertCleaner(db, "release-fn-3", "awesome");
    const propertyId = insertProperty(db, "Release Fn House");
    const claim = claimProperty(db, cleanerId, propertyId);
    if (!claim.ok) throw new Error("expected claim to succeed");

    vi.mocked(broadcast).mockClear();
    const result = releaseProperty(db, cleanerId, claim.pick.id);
    expect(result).toEqual({ ok: true, pick: claim.pick });
    expect(broadcast).toHaveBeenCalledWith({
      type: "pick:released",
      payload: { property_id: propertyId },
    });
  });
});

describe("new Stocktake roles are locked out of the property app", () => {
  for (const role of ["storekeeper", "purchasing", "frontdesk"] as const) {
    it(`403s a ${role} session on every property, leaderboard and status route`, async () => {
      const db = createConnection(":memory:");
      const app = buildApp(db);
      const headers = { cookie: cookieHeader(99, role) };
      for (const url of ["/api/me", "/api/leaderboard", "/api/properties"]) {
        const res = await app.inject({ method: "GET", url, headers });
        expect(res.statusCode, `${url} for ${role}`).toBe(403);
      }
      const claim = await app.inject({
        method: "POST",
        url: "/api/picks",
        headers,
        payload: { property_id: 1 },
      });
      expect(claim.statusCode, `POST /api/picks for ${role}`).toBe(403);
      await app.close();
    });
  }

  it("still admits Admin and Cleaner to the property app", async () => {
    const db = createConnection(":memory:");
    const app = buildApp(db);
    const admin = await app.inject({ method: "GET", url: "/api/properties", headers: { cookie: cookieHeader(1, "admin") } });
    expect(admin.statusCode).toBe(200);
    const cleanerId = insertCleaner(db, "still-allowed");
    const cleaner = await app.inject({
      method: "GET",
      url: "/api/leaderboard",
      headers: { cookie: cookieHeader(cleanerId, "cleaner") },
    });
    expect(cleaner.statusCode).toBe(200);
    await app.close();
  });
});
