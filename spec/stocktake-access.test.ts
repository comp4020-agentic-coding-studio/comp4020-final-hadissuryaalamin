import { beforeAll, describe, expect, inject, it } from "vitest";
import { WebSocket } from "ws";
import { STOCKTAKE_ACCOUNT_ROUTES } from "../src/features/stocktake/account-routes.ts";
import { STOCKTAKE_CATALOGUE_ROUTES } from "../src/features/stocktake/catalogue-routes.ts";
import { STOCKTAKE_COUNT_ROUTES } from "../src/features/stocktake/count-routes.ts";
import { STOCKTAKE_IMAGE_ROUTES } from "../src/features/stocktake/image-routes.ts";
import { STOCKTAKE_REQUEST_ROUTES } from "../src/features/stocktake/request-routes.ts";

// Access contract for task T30a: every Stocktake route is exercised as a
// signed-out caller and as all four roles against the disposable PostgreSQL
// app that pnpm check:postgres starts. Allowed roles must get past the role
// guard; disallowed roles and Cleaners must not.
const baseUrl = inject("baseUrl");

const ADMIN_USERNAME = process.env.SEED_ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD;

const ROUTE_TABLES = [
  ...STOCKTAKE_CATALOGUE_ROUTES,
  ...STOCKTAKE_ACCOUNT_ROUTES,
  ...STOCKTAKE_COUNT_ROUTES,
  ...STOCKTAKE_REQUEST_ROUTES,
  ...STOCKTAKE_IMAGE_ROUTES,
];

const STOCKTAKE_ROLES = ["admin", "storekeeper", "purchasing", "frontdesk"] as const;
const UNKNOWN_ID = 999_999_999;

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

function request(
  path: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
): Promise<Response> {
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

function concrete(path: string): string {
  return `/api/stocktake${path.replace(/:[A-Za-z]+/g, String(UNKNOWN_ID))}`;
}

/** Opens `/ws` and resolves only if the server rejects the upgrade. */
function expectUpgradeRejected(cookie: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const wsUrl = new URL("/ws", baseUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(wsUrl, { headers: { cookie } });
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
let storekeeperCookie: string;
let purchasingCookie: string;
let cleanerCookie: string;
let frontdeskCookie: string;

beforeAll(async () => {
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
    throw new Error("SEED_ADMIN_USERNAME/SEED_ADMIN_PASSWORD are not set in this test process's environment");
  }
  adminCookie = await login(ADMIN_USERNAME, ADMIN_PASSWORD);

  const storekeeper = { username: uniqueName("access-sk"), password: "password123" };
  const purchasing = { username: uniqueName("access-pu"), password: "password123" };
  await expectStatus(await request("/api/stocktake/accounts", {
    method: "POST",
    cookie: adminCookie,
    body: { ...storekeeper, role: "storekeeper" },
  }), 201);
  await expectStatus(await request("/api/stocktake/accounts", {
    method: "POST",
    cookie: adminCookie,
    body: { ...purchasing, role: "purchasing" },
  }), 201);
  storekeeperCookie = await login(storekeeper.username, storekeeper.password);
  purchasingCookie = await login(purchasing.username, purchasing.password);

  const cleaner = { username: uniqueName("access-cl"), password: "password123" };
  await expectStatus(await request("/api/cleaners", {
    method: "POST",
    cookie: adminCookie,
    body: cleaner,
  }), 201);
  cleanerCookie = await login(cleaner.username, cleaner.password);

  // The Channel Manager owns frontdesk accounts; create one the same way.
  const frontdesk = { username: uniqueName("access-fd"), password: "password123" };
  await expectStatus(await request("/api/channel-manager/accounts", {
    method: "POST",
    cookie: adminCookie,
    body: frontdesk,
  }), 201);
  frontdeskCookie = await login(frontdesk.username, frontdesk.password);
});

function cookieFor(role: (typeof STOCKTAKE_ROLES)[number] | "cleaner"): string {
  if (role === "admin") return adminCookie;
  if (role === "storekeeper") return storekeeperCookie;
  if (role === "purchasing") return purchasingCookie;
  if (role === "frontdesk") return frontdeskCookie;
  return cleanerCookie;
}

describe("Stocktake route access matrix", () => {
  it("refuses signed-out callers and Cleaners on every route", async () => {
    for (const route of ROUTE_TABLES) {
      const url = concrete(route.path);
      const label = `${route.method} ${route.path}`;
      await expectStatus(await request(url, { method: route.method }), 401);
      await expectStatus(await request(url, { method: route.method, cookie: cleanerCookie }), 403);
      await expectStatus(await request(url, { method: route.method, cookie: frontdeskCookie }), 403);
    }
  });

  it("refuses every Stocktake role the route does not allow", async () => {
    for (const route of ROUTE_TABLES) {
      const url = concrete(route.path);
      for (const role of STOCKTAKE_ROLES) {
        if ((route.roles as readonly string[]).includes(role)) continue;
        const res = await request(url, { method: route.method, cookie: cookieFor(role) });
        expect(res.status, `${route.method} ${route.path} as ${role}`).toBe(403);
      }
    }
  });

  it("lets every allowed role past the role guard", async () => {
    for (const route of ROUTE_TABLES) {
      const url = concrete(route.path);
      for (const role of route.roles) {
        const res = await request(url, { method: route.method, cookie: cookieFor(role) });
        const text = await res.text();
        // The running app has no image storage, so image routes answer 503 after
        // the role guard. Every other allowed call must stay below 500.
        const pastGuard = res.status < 500 || (res.status === 503 && text.includes("image_storage_unavailable"));
        expect(pastGuard, `${route.method} ${route.path} as ${role}: ${text}`).toBe(true);
        expect(res.status, `${route.method} ${route.path} as ${role}: ${text}`).not.toBe(401);
        expect(res.status, `${route.method} ${route.path} as ${role}: ${text}`).not.toBe(403);
      }
    }
  });

  it("keeps the internal purge route away from user sessions", async () => {
    for (const cookie of [adminCookie, storekeeperCookie, purchasingCookie, cleanerCookie]) {
      const res = await request("/api/internal/stocktake/purge", { method: "POST", cookie });
      expect([401, 503]).toContain(res.status);
    }
  });
});

describe("Existing feature boundaries", () => {
  it("keeps property and leaderboard reads on Admin and Cleaner", async () => {
    for (const path of ["/api/properties", "/api/leaderboard"]) {
      await expectStatus(await request(path, { cookie: adminCookie }), 200);
      await expectStatus(await request(path, { cookie: cleanerCookie }), 200);
      await expectStatus(await request(path, { cookie: storekeeperCookie }), 403);
      await expectStatus(await request(path, { cookie: purchasingCookie }), 403);
    }
  });

  it("keeps Assistant chat and source inspection on Admin and Cleaner", async () => {
    for (const path of ["/api/assistant", "/api/assistant/sources"]) {
      await expectStatus(await request(path, { method: "POST", cookie: storekeeperCookie, body: {} }), 403);
      await expectStatus(await request(path, { method: "POST", cookie: purchasingCookie, body: {} }), 403);
      const cleaner = await request(path, { method: "POST", cookie: cleanerCookie, body: {} });
      expect(cleaner.status, `${path} as Cleaner`).not.toBe(403);
      const admin = await request(path, { method: "POST", cookie: adminCookie, body: {} });
      expect(admin.status, `${path} as Admin`).not.toBe(403);
    }
  });

  it("keeps Assistant usage Admin-only", async () => {
    await expectStatus(await request("/api/assistant/usage", { cookie: adminCookie }), 200);
    await expectStatus(await request("/api/assistant/usage", { cookie: cleanerCookie }), 403);
    await expectStatus(await request("/api/assistant/usage", { cookie: storekeeperCookie }), 403);
    await expectStatus(await request("/api/assistant/usage", { cookie: purchasingCookie }), 403);
  });

  it("refuses property WebSocket upgrades for the new roles", async () => {
    await expectUpgradeRejected(storekeeperCookie);
    await expectUpgradeRejected(purchasingCookie);
    await expectUpgradeRejected(frontdeskCookie);
  });
});
