import { createHmac } from "node:crypto";
import { beforeAll, describe, expect, inject, it } from "vitest";
import { CHANNEL_MANAGER_ROUTES } from "../src/features/channel-manager/routes.ts";

// Running-server contract for the Channel Manager (task T10b): the HTTP phase
// of `pnpm check:postgres` starts the real app against disposable PostgreSQL.
// That app has no Channex client (no CHANNEX_API_KEY), so Channex-backed
// routes answer 503 channex_unconfigured, and the webhook/cron endpoints are
// secret-gated (the test process sets CHANNEX_WEBHOOK_SECRET / CRON_SECRET).
const baseUrl = inject("baseUrl");

const ADMIN_USERNAME = process.env.SEED_ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD;

const CHANNEX_WEBHOOK_SECRET = "ci-channex-webhook-secret";
const CRON_SECRET = "ci-cron-secret";
const SYNC_SCOPE = "staycrew:channel-manager-sync:v1";

const ROLES = ["admin", "frontdesk", "storekeeper", "purchasing", "cleaner"] as const;
type Role = (typeof ROLES)[number];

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
  options: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (options.headers) Object.assign(headers, options.headers);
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

/** Replaces `:param` path segments with a dummy id, matching the route table shape. */
function concrete(path: string): string {
  return `/api/channel-manager${path.replace(/:[A-Za-z]+/g, "1")}`;
}

let adminCookie: string;
let frontdeskCookie: string;
let storekeeperCookie: string;
let purchasingCookie: string;
let cleanerCookie: string;
let propertyId: number;

async function createRoleUser(role: "storekeeper" | "purchasing", adminCookie: string): Promise<string> {
  const username = uniqueName(role === "storekeeper" ? "cm-sk" : "cm-pu");
  const password = "password123";
  const res = await request("/api/stocktake/accounts", {
    method: "POST",
    cookie: adminCookie,
    body: { username, password, role },
  });
  await expectStatus(res, 201);
  return login(username, password);
}

beforeAll(async () => {
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
    throw new Error("SEED_ADMIN_USERNAME/SEED_ADMIN_PASSWORD are not set in this test process's environment");
  }
  adminCookie = await login(ADMIN_USERNAME, ADMIN_PASSWORD);

  storekeeperCookie = await createRoleUser("storekeeper", adminCookie);
  purchasingCookie = await createRoleUser("purchasing", adminCookie);

  const cleaner = { username: uniqueName("cm-cl"), password: "password123" };
  const cleanerRes = await request("/api/cleaners", { method: "POST", cookie: adminCookie, body: cleaner });
  await expectStatus(cleanerRes, 201);
  cleanerCookie = await login(cleaner.username, cleaner.password);

  const frontdesk = { username: uniqueName("cm-fd"), password: "password123" };
  const fdRes = await request("/api/channel-manager/accounts", {
    method: "POST",
    cookie: adminCookie,
    body: frontdesk,
  });
  await expectStatus(fdRes, 201);
  frontdeskCookie = await login(frontdesk.username, frontdesk.password);

  const propertyRes = await request("/api/properties", {
    method: "POST",
    cookie: adminCookie,
    body: { name: uniqueName("Property"), address: "1 Example St" },
  });
  const propertyBody = (await expectStatus(propertyRes, 201)) as { id: number };
  propertyId = propertyBody.id;
});

function cookieFor(role: Role): string {
  if (role === "admin") return adminCookie;
  if (role === "frontdesk") return frontdeskCookie;
  if (role === "storekeeper") return storekeeperCookie;
  if (role === "purchasing") return purchasingCookie;
  return cleanerCookie;
}

describe("Channel Manager route access matrix", () => {
  it("refuses signed-out callers on every route in the route table", async () => {
    for (const route of CHANNEL_MANAGER_ROUTES) {
      const url = concrete(route.path);
      const res = await request(url, { method: route.method });
      expect(res.status, `${route.method} ${route.path}`).toBe(401);
    }
  });

  it("refuses every role the route does not allow", async () => {
    for (const route of CHANNEL_MANAGER_ROUTES) {
      const url = concrete(route.path);
      for (const role of ROLES) {
        if ((route.roles as readonly string[]).includes(role)) continue;
        const res = await request(url, { method: route.method, cookie: cookieFor(role) });
        expect(res.status, `${route.method} ${route.path} as ${role}`).toBe(403);
      }
    }
  });

  it("lets every allowed role past the role guard", async () => {
    for (const route of CHANNEL_MANAGER_ROUTES) {
      const url = concrete(route.path);
      for (const role of route.roles) {
        const res = await request(url, { method: route.method, cookie: cookieFor(role) });
        const text = await res.text();
        expect(res.status, `${route.method} ${route.path} as ${role}: ${text}`).not.toBe(401);
        expect(res.status, `${route.method} ${route.path} as ${role}: ${text}`).not.toBe(403);
      }
    }
  });
});

describe("Frontdesk Channel Manager surface", () => {
  it("lets frontdesk read bookings, properties and calendar with the expected JSON shape", async () => {
    const bookingsRes = await request("/api/channel-manager/bookings", { cookie: frontdeskCookie });
    const bookingsBody = (await expectStatus(bookingsRes, 200)) as {
      bookings: unknown[];
      summary: unknown;
      sync: unknown;
    };
    expect(Array.isArray(bookingsBody.bookings)).toBe(true);
    expect(bookingsBody.summary).toBeDefined();
    expect(bookingsBody.sync).toBeDefined();

    const propertiesRes = await request("/api/channel-manager/properties", { cookie: frontdeskCookie });
    const propertiesBody = (await expectStatus(propertiesRes, 200)) as { properties: unknown[] };
    expect(Array.isArray(propertiesBody.properties)).toBe(true);

    const calendarUrl = `/api/channel-manager/calendar?propertyId=${propertyId}&from=2026-12-01&to=2026-12-31`;
    const calendarRes = await request(calendarUrl, { cookie: frontdeskCookie });
    const calendarBody = (await expectStatus(calendarRes, 200)) as {
      property: { property_id: number; name: string; currency: string; timezone: string; base_rate: number; default_min_stay: number; connection_status: string };
      days: unknown[];
      bookings: unknown[];
      blocks: unknown[];
    };
    expect(calendarBody.property.property_id).toBe(propertyId);
    expect(typeof calendarBody.property.name).toBe("string");
    expect(Array.isArray(calendarBody.days)).toBe(true);
  });

  it("refuses frontdesk on accounts and the admin-only property routes", async () => {
    await expectStatus(await request("/api/channel-manager/accounts", { cookie: frontdeskCookie }), 403);
    await expectStatus(await request("/api/channel-manager/accounts", {
      method: "POST",
      cookie: frontdeskCookie,
      body: { username: uniqueName("nope"), password: "password123" },
    }), 403);
    for (const path of [
      "/properties/1/settings",
      "/properties/1/connect",
      "/properties/1/webhook",
      "/properties/1/iframe-token",
      "/properties/1/resync",
    ]) {
      const method = path.endsWith("settings") ? "PUT" : "POST";
      const res = await request(`/api/channel-manager${path}`, { method, cookie: frontdeskCookie });
      expect(res.status, `${method} ${path} as frontdesk`).toBe(403);
    }
  });
});

describe("Channex webhook and cron sync authentication", () => {
  it("answers 401 for the webhook without or with a wrong secret", async () => {
    const noHeader = await request("/api/webhooks/channex", { method: "POST", body: {} });
    expect(noHeader.status).toBe(401);
    const wrong = await request("/api/webhooks/channex", {
      method: "POST",
      headers: { "x-channex-webhook-secret": "wrong-secret" },
      body: {},
    });
    expect(wrong.status).toBe(401);
  });

  it("does not answer 401 for the webhook with the right secret (503 channex_unconfigured)", async () => {
    const res = await request("/api/webhooks/channex", {
      method: "POST",
      headers: { "x-channex-webhook-secret": CHANNEX_WEBHOOK_SECRET },
      body: {},
    });
    const body = (await expectStatus(res, 503)) as { code?: string };
    expect(body.code).toBe("channex_unconfigured");
  });

  it("answers 401 for the internal sync without or with a wrong secret", async () => {
    const noHeader = await request("/api/internal/channel-manager/sync", { method: "POST", body: {} });
    expect(noHeader.status).toBe(401);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const wrongSignature = "v1=" + createHmac("sha256", "wrong-secret")
      .update(`${SYNC_SCOPE}:${timestamp}`).digest("hex");
    const wrong = await request("/api/internal/channel-manager/sync", {
      method: "POST",
      headers: { "x-staycrew-timestamp": timestamp, "x-staycrew-signature": wrongSignature },
      body: {},
    });
    expect(wrong.status).toBe(401);
  });

  it("does not answer 401 for the internal sync with the right secret (503 channex_unconfigured)", async () => {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = "v1=" + createHmac("sha256", CRON_SECRET)
      .update(`${SYNC_SCOPE}:${timestamp}`).digest("hex");
    const res = await request("/api/internal/channel-manager/sync", {
      method: "POST",
      headers: { "x-staycrew-timestamp": timestamp, "x-staycrew-signature": signature },
      body: {},
    });
    const body = (await expectStatus(res, 503)) as { code?: string };
    expect(body.code).toBe("channex_unconfigured");
  });
});

describe("Frontdesk account operations", () => {
  it("creates a frontdesk account, rejects a duplicate username with 409 name_taken, and the new user can log in", async () => {
    const username = uniqueName("cm-fd-new");
    const password = "password123";
    const created = await request("/api/channel-manager/accounts", {
      method: "POST",
      cookie: adminCookie,
      body: { username, password },
    });
    const createdBody = (await expectStatus(created, 201)) as { user_id: number; username: string; role: string };
    expect(createdBody.username).toBe(username);
    expect(createdBody.role).toBe("frontdesk");

    const duplicate = await request("/api/channel-manager/accounts", {
      method: "POST",
      cookie: adminCookie,
      body: { username, password },
    });
    const duplicateBody = (await expectStatus(duplicate, 409)) as { code?: string };
    expect(duplicateBody.code).toBe("name_taken");

    const loginRes = await login(username, password);
    expect(loginRes).toContain("session=");
  });
});

describe("Input validation", () => {
  it("returns 400 invalid_input with fields for a bad body on POST /blocks", async () => {
    const res = await request("/api/channel-manager/blocks", {
      method: "POST",
      cookie: adminCookie,
      body: {},
    });
    const body = (await expectStatus(res, 400)) as { code?: string; fields?: { field: string }[] };
    expect(body.code).toBe("invalid_input");
    expect(Array.isArray(body.fields)).toBe(true);
    expect((body.fields ?? []).length).toBeGreaterThan(0);
  });

  it("returns 400 invalid_input with fields for a bad body on PUT /ari", async () => {
    const res = await request("/api/channel-manager/ari", {
      method: "PUT",
      cookie: adminCookie,
      body: {},
    });
    const body = (await expectStatus(res, 400)) as { code?: string; fields?: { field: string }[] };
    expect(body.code).toBe("invalid_input");
    expect(Array.isArray(body.fields)).toBe(true);
    expect((body.fields ?? []).length).toBeGreaterThan(0);
  });
});
