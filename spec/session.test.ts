import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { WebSocket } from "ws";
import { createSessionToken } from "../src/auth/session.ts";
import { PostgresDatabase } from "../src/db/postgres.ts";

// Session contract: the database, not the signed cookie's role, decides what a
// caller may do. These tests run against the disposable app that
// pnpm check:postgres starts.
const baseUrl = inject("baseUrl");

const ADMIN_USERNAME = process.env.SEED_ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD;
const databaseUrl = process.env.DATABASE_URL;

const owner = databaseUrl ? new PostgresDatabase(databaseUrl) : null;

function uniqueName(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function login(username: string, password: string): Promise<string> {
  const res = await fetch(new URL("/login", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (res.status !== 200) throw new Error(`login as "${username}" failed with ${res.status} (${await res.text()})`);
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error(`login as "${username}" returned 200 but no set-cookie header`);
  return setCookie.split(";")[0];
}

function request(path: string, options: { method?: string; cookie?: string; body?: unknown } = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  return fetch(new URL(path, baseUrl), {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

async function expectStatus(res: Response, status: number): Promise<unknown> {
  const text = await res.text();
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}

async function createAndLoginCleaner(adminCookie: string): Promise<{ userId: number; cookie: string; username: string }> {
  const username = uniqueName("session-cleaner");
  const password = "password123";
  const res = await request("/api/cleaners", { method: "POST", cookie: adminCookie, body: { username, password } });
  const body = (await expectStatus(res, 201)) as { user_id: number };
  return { userId: body.user_id, cookie: await login(username, password), username };
}

async function createStorekeeper(): Promise<number> {
  const row = await owner!.query<{ id: number }>(
    "INSERT INTO staycrew.users (username, password_hash, role) VALUES ($1, $2, 'storekeeper') RETURNING id",
    [uniqueName("session-sk"), "unused"],
  );
  return row.rows[0].id;
}

function cookieFor(userId: number, role: "admin" | "cleaner" | "storekeeper" | "purchasing"): string {
  return `session=${encodeURIComponent(createSessionToken({ user_id: userId, role }, process.env))}`;
}

/**
 * Deletes the user row directly. Deleting through the Admin API would trigger
 * a global rank recompute that resets other specs' ranks while they run in
 * parallel; this test only needs the identity to disappear.
 */
async function deleteUserDirect(userId: number): Promise<void> {
  // Delete dependents first: nothing here cascades from users.
  await owner!.query("DELETE FROM staycrew.picks WHERE cleaner_id = $1", [userId]);
  await owner!.query("DELETE FROM staycrew.assistant_usage WHERE user_id = $1", [userId]);
  await owner!.query("DELETE FROM staycrew.cleaners WHERE user_id = $1", [userId]);
  await owner!.query("DELETE FROM staycrew.users WHERE id = $1", [userId]);
}

/** Opens `/ws` and resolves only if the server rejects the upgrade. */
function expectUpgradeRejected(cookie?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const wsUrl = new URL("/ws", baseUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(wsUrl, cookie ? { headers: { cookie } } : {});
    const settle = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("the server accepted an upgrade it should have refused"));
    }, 3000);
    ws.once("error", settle);
    ws.once("close", settle);
    ws.once("unexpected-response", settle);
    ws.once("open", () => {
      clearTimeout(timer);
      ws.terminate();
      reject(new Error("the server accepted an upgrade it should have refused"));
    });
  });
}

let adminCookie: string;

beforeAll(async () => {
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
    throw new Error("SEED_ADMIN_USERNAME/SEED_ADMIN_PASSWORD are not set in this test process's environment");
  }
  adminCookie = await login(ADMIN_USERNAME, ADMIN_PASSWORD);
});

afterAll(async () => {
  await owner?.close();
});

describe("GET /api/session", () => {
  it("returns the signed-in Admin's identity", async () => {
    const body = (await expectStatus(await request("/api/session", { cookie: adminCookie }), 200)) as {
      user_id: number;
      username: string;
      role: string;
    };
    expect(body.username).toBe(ADMIN_USERNAME);
    expect(body.role).toBe("admin");
    expect(Number.isSafeInteger(body.user_id)).toBe(true);
  });

  it("returns 401 when signed out or carrying a malformed cookie", async () => {
    await expectStatus(await request("/api/session"), 401);
    await expectStatus(await request("/api/session", { cookie: "session=%E0%A4%A" }), 401);
    await expectStatus(await request("/api/session", { cookie: "session=not-a-token" }), 401);
  });

  it("returns 401 after the user is deleted", async () => {
    const cleaner = await createAndLoginCleaner(adminCookie);
    await expectStatus(await request("/api/session", { cookie: cleaner.cookie }), 200);
    await deleteUserDirect(cleaner.userId);
    await expectStatus(await request("/api/session", { cookie: cleaner.cookie }), 401);
  });

  it("reports the frontdesk role for a frontdesk user", async () => {
    const username = uniqueName("session-fd");
    const password = "password123";
    const res = await request("/api/channel-manager/accounts", {
      method: "POST",
      cookie: adminCookie,
      body: { username, password },
    });
    await expectStatus(res, 201);
    const cookie = await login(username, password);
    const body = (await expectStatus(await request("/api/session", { cookie }), 200)) as {
      user_id: number;
      username: string;
      role: string;
    };
    expect(body.username).toBe(username);
    expect(body.role).toBe("frontdesk");
    expect(Number.isSafeInteger(body.user_id)).toBe(true);
    // FR-03: signing in as frontdesk opens the Channel Manager workspace
    // directly (the frontdesk destination is /cm-bookings.html).
    const pageRes = await fetch(new URL("/cm-bookings.html", baseUrl));
    expect(pageRes.status).toBe(200);
  });

  it("uses the current database role even when the cookie claims another", async () => {
    const cleaner = await createAndLoginCleaner(adminCookie);
    const forged = cookieFor(cleaner.userId, "admin");
    const body = (await expectStatus(await request("/api/session", { cookie: forged }), 200)) as { role: string };
    expect(body.role).toBe("cleaner");
    // The Admin-only route must judge the current role, not the cookie.
    await expectStatus(await request("/api/properties", {
      method: "POST",
      cookie: forged,
      body: { name: uniqueName("Forged"), address: "1 Example St" },
    }), 403);
  });
});

describe("/ws upgrade identity", () => {
  it("rejects signed-out and malformed upgrade cookies without crashing", async () => {
    await expectUpgradeRejected();
    await expectUpgradeRejected("session=%E0%A4%A");
    await expectUpgradeRejected("session=not-a-token");
    await expectStatus(await request("/api/session", { cookie: adminCookie }), 200);
  });

  it("rejects a socket for a deleted user", async () => {
    const cleaner = await createAndLoginCleaner(adminCookie);
    await deleteUserDirect(cleaner.userId);
    await expectUpgradeRejected(cleaner.cookie);
  });

  it.skipIf(!databaseUrl)("rejects a Storekeeper even with a valid signed cookie", async () => {
    const userId = await createStorekeeper();
    await expectUpgradeRejected(cookieFor(userId, "storekeeper"));
  });
});
