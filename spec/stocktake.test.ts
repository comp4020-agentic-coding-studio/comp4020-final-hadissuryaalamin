import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { getCount } from "../src/features/stocktake/counts.ts";
import { listCatalogue } from "../src/features/stocktake/catalogue.ts";
import type { StocktakeActor } from "../src/features/stocktake/types.ts";
import { PostgresDatabase } from "../src/db/postgres.ts";

// Functional Stocktake contracts for task T30a. These run against the
// disposable PostgreSQL app that pnpm check:postgres starts, and compare a
// direct operation result with the same operation over HTTP.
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

async function expectStatusIn(res: Response, statuses: number[]): Promise<unknown> {
  const text = await res.text();
  if (!statuses.includes(res.status)) {
    throw new Error(`expected one of ${statuses.join(", ")}, got ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : undefined;
}

let adminCookie: string;
let storekeeperCookie: string;
let purchasingCookie: string;
let cleanerCookie: string;
let adminId: number;
let storekeeperId: number;

beforeAll(async () => {
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
    throw new Error("SEED_ADMIN_USERNAME/SEED_ADMIN_PASSWORD are not set in this test process's environment");
  }
  adminCookie = await login(ADMIN_USERNAME, ADMIN_PASSWORD);
  adminId = ((await expectStatus(await request("/api/session", { cookie: adminCookie }), 200)) as { user_id: number }).user_id;

  const storekeeper = { username: uniqueName("functional-sk"), password: "password123" };
  const purchasing = { username: uniqueName("functional-pu"), password: "password123" };
  const created = (await expectStatus(await request("/api/stocktake/accounts", {
    method: "POST",
    cookie: adminCookie,
    body: { ...storekeeper, role: "storekeeper" },
  }), 201)) as { user_id: number };
  storekeeperId = created.user_id;
  await expectStatus(await request("/api/stocktake/accounts", {
    method: "POST",
    cookie: adminCookie,
    body: { ...purchasing, role: "purchasing" },
  }), 201);
  storekeeperCookie = await login(storekeeper.username, storekeeper.password);
  purchasingCookie = await login(purchasing.username, purchasing.password);

  const cleaner = { username: uniqueName("functional-cl"), password: "password123" };
  await expectStatus(await request("/api/cleaners", { method: "POST", cookie: adminCookie, body: cleaner }), 201);
  cleanerCookie = await login(cleaner.username, cleaner.password);
});

afterAll(async () => {
  await owner?.close();
});

describe("GET /api/session for the Stocktake roles", () => {
  it("returns the current database role for each role", async () => {
    const expected: [string, string][] = [
      [adminCookie, "admin"],
      [storekeeperCookie, "storekeeper"],
      [purchasingCookie, "purchasing"],
      [cleanerCookie, "cleaner"],
    ];
    for (const [cookie, role] of expected) {
      const body = (await expectStatus(await request("/api/session", { cookie }), 200)) as { role: string };
      expect(body.role).toBe(role);
    }
  });
});

describe("Admin Catalogue and High TO", () => {
  it("creates and reads the Catalogue, and toggles High TO", async () => {
    const category = (await expectStatus(await request("/api/stocktake/categories", {
      method: "POST",
      cookie: adminCookie,
      body: { name: uniqueName("Category") },
    }), 201)) as { id: number };

    const supplier = (await expectStatus(await request("/api/stocktake/suppliers", {
      method: "POST",
      cookie: adminCookie,
      body: { name: uniqueName("Supplier"), order_days: [1, 4] },
    }), 201)) as { id: number };

    const item = (await expectStatus(await request("/api/stocktake/items", {
      method: "POST",
      cookie: adminCookie,
      body: {
        name: uniqueName("Item"),
        category_id: category.id,
        count_unit: "each",
        par: 10,
        supplier_id: supplier.id,
        purchase_price: 2.5,
        count_frequency: "daily",
        high_to_pct: 15,
        active: true,
      },
    }), 201)) as { id: number; name: string };

    const catalogue = (await expectStatus(await request("/api/stocktake/catalogue", { cookie: adminCookie }), 200)) as {
      items: { id: number }[];
      suppliers: { id: number }[];
      categories: { id: number }[];
      high_to: { on: boolean; since: string | null };
    };
    expect(catalogue.items.some((row) => row.id === item.id)).toBe(true);
    expect(catalogue.suppliers.some((row) => row.id === supplier.id)).toBe(true);
    expect(catalogue.categories.some((row) => row.id === category.id)).toBe(true);

    const on = (await expectStatus(await request("/api/stocktake/settings/high-to", {
      method: "PUT",
      cookie: adminCookie,
      body: { on: true },
    }), 200)) as { on: boolean; since: string | null };
    expect(on.on).toBe(true);
    expect(typeof on.since).toBe("string");

    const off = (await expectStatus(await request("/api/stocktake/settings/high-to", {
      method: "PUT",
      cookie: adminCookie,
      body: { on: false },
    }), 200)) as { on: boolean; since: string | null };
    expect(off).toEqual({ on: false, since: null });
  });

  it("lists the two Stocktake accounts and never the Cleaner", async () => {
    const body = (await expectStatus(await request("/api/stocktake/accounts", { cookie: adminCookie }), 200)) as {
      accounts: { username: string; role: string }[];
    };
    expect(body.accounts.some((account) => account.role === "storekeeper")).toBe(true);
    expect(body.accounts.some((account) => account.role === "purchasing")).toBe(true);
    expect(body.accounts.every((account) => account.role !== "cleaner")).toBe(true);
  });

  it("matches the direct Catalogue read with the HTTP response", async () => {
    const actor: StocktakeActor = { userId: adminId, role: "admin", via: "web" };
    const direct = await listCatalogue(owner!, actor);
    const http = await expectStatus(await request("/api/stocktake/catalogue", { cookie: adminCookie }), 200);
    expect(http).toEqual(direct);
  });
});

describe("Storekeeper counting", () => {
  it("starts a count, adds an item, saves and confirms it", async () => {
    const category = (await expectStatus(await request("/api/stocktake/categories", {
      method: "POST",
      cookie: adminCookie,
      body: { name: uniqueName("Count category") },
    }), 201)) as { id: number };
    const item = (await expectStatus(await request("/api/stocktake/items", {
      method: "POST",
      cookie: adminCookie,
      body: {
        name: uniqueName("Count item"),
        category_id: category.id,
        count_unit: "each",
        par: 10,
        count_frequency: "daily",
        high_to_pct: 15,
        active: true,
      },
    }), 201)) as { id: number };

    const count = (await expectStatusIn(await request("/api/stocktake/counts", {
      method: "POST",
      cookie: storekeeperCookie,
    }), [200, 201])) as { id: number; status: string };
    expect(count.status).toBe("open");

    const added = (await expectStatusIn(await request(`/api/stocktake/counts/${count.id}/lines`, {
      method: "POST",
      cookie: storekeeperCookie,
      body: { item_id: item.id },
    }), [200, 201])) as { line: { revision: number } };

    const saved = (await expectStatus(await request(`/api/stocktake/counts/${count.id}/lines/${item.id}`, {
      method: "PUT",
      cookie: storekeeperCookie,
      body: { shelf: 3, storage: 4, revision: added.line.revision },
    }), 200)) as { line: { revision: number; confirmed: boolean; on_hand: number } };
    expect(saved.line.confirmed).toBe(true);
    expect(saved.line.on_hand).toBe(7);

    const confirmed = (await expectStatus(await request(`/api/stocktake/counts/${count.id}/lines/${item.id}/confirm`, {
      method: "POST",
      cookie: storekeeperCookie,
      body: { revision: saved.line.revision },
    }), 200)) as { line: { confirmed: boolean } };
    expect(confirmed.line.confirmed).toBe(true);

    const detail = (await expectStatus(await request(`/api/stocktake/counts/${count.id}`, {
      cookie: storekeeperCookie,
    }), 200)) as { id: number; lines: { item_id: number; confirmed: boolean }[] };
    expect(detail.lines.find((line) => line.item_id === item.id)?.confirmed).toBe(true);

    const direct = await getCount(owner!, count.id, { userId: storekeeperId, role: "storekeeper", via: "web" });
    expect(detail).toEqual(direct);
  });

  it("returns the Today summary for a Storekeeper", async () => {
    const body = (await expectStatus(await request("/api/stocktake/today", { cookie: storekeeperCookie }), 200)) as {
      date: string;
      due_count: number;
      addable_items: unknown[];
    };
    expect(body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isInteger(body.due_count)).toBe(true);
    expect(Array.isArray(body.addable_items)).toBe(true);
  });
});

describe("Purchasing request reads", () => {
  it("lists requests and returns 404 for an unknown request", async () => {
    const body = (await expectStatus(await request("/api/stocktake/requests", { cookie: purchasingCookie }), 200)) as {
      requests: unknown[];
      counts: { pending: number; incoming: number };
      next_before: number | null;
    };
    expect(Array.isArray(body.requests)).toBe(true);
    expect(Number.isInteger(body.counts.pending)).toBe(true);
    expect(Number.isInteger(body.counts.incoming)).toBe(true);
    expect(body.next_before === null || Number.isInteger(body.next_before)).toBe(true);

    await expectStatus(await request("/api/stocktake/requests/999999999", { cookie: purchasingCookie }), 404);
    await expectStatus(await request("/api/stocktake/requests/999999999/approve", {
      method: "POST",
      cookie: purchasingCookie,
      body: { drops: [] },
    }), 404);
  });
});
