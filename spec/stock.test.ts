import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { WebSocket } from "ws";

// HTTP and WebSocket contracts for the Stocktake and Delivery tool: who may
// reach it, the count -> request -> delivery loop, and what open screens are
// told. Same running-instance pattern as spec/http.test.ts (admin seed login,
// disposable data) and spec/realtime.test.ts (a `ws` client). Helpers are
// duplicated rather than shared, matching those files' self-contained style.
//
// SLACK_TEST_STUB=1 makes the Slack post a no-op that still returns a message
// timestamp, so "one Slack request per supplier" is observed here the way a
// person sees it: every request order carries its own, distinct Slack message
// timestamp once it has been sent. Message text and failure handling are
// unit-tested in src/stock, since spec/ only sees HTTP.
const baseUrl = inject("baseUrl");

const ADMIN_USERNAME = process.env.SEED_ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD;
const TOOL = "stocktake-delivery";

async function login(username: string, password: string): Promise<string> {
  const res = await fetch(new URL("/login", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (res.status !== 200) {
    throw new Error(
      `login as "${username}" failed with ${res.status} (${await res.text()}); ` +
        `if this is the admin login, check SEED_ADMIN_USERNAME/SEED_ADMIN_PASSWORD ` +
        `were set BEFORE the server booted (see spec/http.test.ts).`,
    );
  }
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

function uniqueName(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function expectStatus<T = unknown>(res: Response, status: number): Promise<T> {
  const text = await res.text();
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

async function createAndLoginCleaner(adminCookie: string): Promise<{ userId: number; cookie: string }> {
  const username = uniqueName("stock-cleaner");
  const password = "password123";
  const body = await expectStatus<{ user_id: number }>(
    await request("/api/cleaners", { method: "POST", cookie: adminCookie, body: { username, password } }), 201);
  return { userId: body.user_id, cookie: await login(username, password) };
}

async function setAccess(adminCookie: string, userId: number, granted: boolean): Promise<void> {
  await expectStatus(await request(`/api/tools/${TOOL}/access`, { method: "PUT", cookie: adminCookie, body: { user_id: userId, granted } }), 200);
}

type RealtimeMessage = { type: string; payload?: unknown };
interface SocketHandle {
  waitFor(predicate: (msg: RealtimeMessage) => boolean, timeoutMs?: number): Promise<RealtimeMessage>;
  close(): void;
}

function connectSocket(cookie: string): Promise<SocketHandle> {
  return new Promise((resolve, reject) => {
    const wsUrl = new URL("/ws", baseUrl);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(wsUrl, { headers: { cookie } });
    const messages: RealtimeMessage[] = [];
    const waiters: { predicate: (msg: RealtimeMessage) => boolean; settle: (msg: RealtimeMessage) => void }[] = [];
    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString()) as RealtimeMessage;
      messages.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(msg)) { waiters[i].settle(msg); waiters.splice(i, 1); }
      }
    });
    ws.once("open", () => resolve({
      waitFor(predicate, timeoutMs = 3000) {
        const already = messages.find(predicate);
        if (already) return Promise.resolve(already);
        return new Promise((res, rej) => {
          const settle = (msg: RealtimeMessage) => { clearTimeout(timer); res(msg); };
          const timer = setTimeout(() => {
            const idx = waiters.findIndex((w) => w.settle === settle);
            if (idx !== -1) waiters.splice(idx, 1);
            rej(new Error(`timed out after ${timeoutMs}ms waiting for a realtime message; saw: ${JSON.stringify(messages)}`));
          }, timeoutMs);
          waiters.push({ predicate, settle });
        });
      },
      close: () => ws.close(),
    }));
    ws.once("error", reject);
  });
}

type Line = { id: number; item_id: number; item_name: string; counted: number; requested: number; ordered: number; received: number; outstanding: number };
type Order = { id: number; supplier: string; status: string; slack_message_ts: string | null; outstanding: number; lines: Line[] };

let adminCookie: string;
let buddy: { userId: number; cookie: string };
let outsider: { userId: number; cookie: string };
let socket: SocketHandle;
let sessionId: number | undefined;
let sessionFinished = false;

// Everything this file creates is named from one run id, so assertions are
// about its own data and never about whatever else the app already holds.
const SUPPLIER_A = uniqueName("SupplierA");
const SUPPLIER_B = uniqueName("SupplierB");
let itemA: number;
let itemB: number;
let itemNoPar: number;

const requestedOrders = async (cookie: string): Promise<Order[]> =>
  (await expectStatus<{ orders: Order[] }>(await request("/api/orders?status=requested", { cookie }), 200)).orders
    .filter((order) => order.supplier === SUPPLIER_A || order.supplier === SUPPLIER_B);

beforeAll(async () => {
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
    throw new Error(
      "SEED_ADMIN_USERNAME/SEED_ADMIN_PASSWORD are not set in this test process's " +
        "environment — see the comment above ADMIN_USERNAME in spec/http.test.ts.",
    );
  }
  adminCookie = await login(ADMIN_USERNAME, ADMIN_PASSWORD);
  buddy = await createAndLoginCleaner(adminCookie);
  outsider = await createAndLoginCleaner(adminCookie);
  await setAccess(adminCookie, buddy.userId, true);

  // One open count per type is a rule of the app, so a count somebody left open
  // would make this file's session fail to start. Say so plainly rather than
  // finishing a count this file did not begin.
  const open = await expectStatus<{ session: { id: number } | null }>(
    await request("/api/stock/sessions/current?type=stock", { cookie: adminCookie }), 200);
  if (open.session) {
    throw new Error(`A Stock count (#${open.session.id}) is already open on this app. Finish it, or run against a fresh database.`);
  }

  const make = async (body: object) => (await expectStatus<{ id: number }>(
    await request("/api/stock/items", { method: "POST", cookie: adminCookie, body }), 201)).id;
  itemA = await make({ name: uniqueName("Spec tissue"), category: "Consumables", par: 10, supplier: SUPPLIER_A });
  itemB = await make({ name: uniqueName("Spec soap"), category: "Consumables", par: 6, supplier: SUPPLIER_B });
  itemNoPar = await make({ name: uniqueName("Spec pump"), category: "Containers", supplier: SUPPLIER_A });
  socket = await connectSocket(buddy.cookie);
});

afterAll(async () => {
  socket?.close();
  // Never leave a count open for the next run if an assertion failed halfway.
  if (sessionId !== undefined && !sessionFinished) {
    await request(`/api/stock/sessions/${sessionId}/finish`, { method: "POST", cookie: adminCookie });
  }
});

describe("who can reach the tool", () => {
  // Every route the tool registers. When a route is added, it belongs in this list.
  const ROUTES: [string, string, object?][] = [
    ["GET", "/api/stock/items"],
    ["POST", "/api/stock/items", { name: "x", category: "Cleaning" }],
    ["PATCH", "/api/stock/items/1", { par: 1 }],
    ["POST", "/api/stock/sessions", { type: "stock" }],
    ["GET", "/api/stock/sessions/current?type=stock"],
    ["GET", "/api/stock/shortfall?type=stock"],
    ["POST", "/api/stock/sessions/1/finish"],
    ["PUT", "/api/stock/sessions/1/counts", { item_id: 1, quantity: 1 }],
    ["GET", "/api/orders"],
    ["POST", "/api/orders", { supplier: "x" }],
    ["PATCH", "/api/orders/1", { status: "placed" }],
    ["POST", "/api/orders/1/request"],
    ["POST", "/api/orders/1/deliveries", { lines: [{ order_line_id: 1, quantity: 1 }] }],
    ["GET", "/api/soiled-linen"],
    ["POST", "/api/soiled-linen", { arrival_date: "2026-12-08", sheet_type: "plain", pieces: 1 }],
  ];

  it("answers 401 to every route with no session", async () => {
    for (const [method, path, body] of ROUTES) {
      const res = await request(path, { method, body });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it("answers 403, with a message, to a signed-in account that has no grant", async () => {
    for (const [method, path, body] of ROUTES) {
      const res = await request(path, { method, body, cookie: outsider.cookie });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(((await res.json()) as { error: string }).error, `${method} ${path}`).toMatch(/access/i);
    }
  });

  it("keeps order, catalogue and delivery-admin routes away from a grant holder who is not an admin", async () => {
    const adminOnly: [string, string, object][] = [
      ["POST", "/api/stock/items", { name: "x", category: "Cleaning" }],
      ["PATCH", `/api/stock/items/${itemA}`, { par: 99 }],
      ["POST", "/api/orders", { supplier: "x" }],
      ["PATCH", "/api/orders/1", { status: "placed" }],
    ];
    for (const [method, path, body] of adminOnly) {
      expect((await request(path, { method, body, cookie: buddy.cookie })).status, `${method} ${path}`).toBe(403);
    }
  });

  it("lists the tool on the hub only for people who may open it", async () => {
    const slugs = async (cookie: string) =>
      (await expectStatus<{ tools: { slug: string }[] }>(await request("/api/tools", { cookie }), 200)).tools.map((tool) => tool.slug);
    expect(await slugs(adminCookie)).toContain(TOOL);
    expect(await slugs(buddy.cookie)).toContain(TOOL);
    expect(await slugs(outsider.cookie)).not.toContain(TOOL);
  });
});

describe("counting", () => {
  it("lets a grant holder list the catalogue by type, with par", async () => {
    const stock = (await expectStatus<{ items: { id: number; par: number | null }[] }>(
      await request("/api/stock/items?type=stock", { cookie: buddy.cookie }), 200)).items;
    expect(stock.find((item) => item.id === itemA)?.par).toBe(10);
    expect(stock.find((item) => item.id === itemNoPar)?.par).toBeNull();
    const linen = (await expectStatus<{ items: { id: number }[] }>(
      await request("/api/stock/items?type=capital_linen", { cookie: buddy.cookie }), 200)).items;
    expect(linen.some((item) => item.id === itemA)).toBe(false);
  });

  it("starts a count as the signed-in person and ignores a counter named in the body", async () => {
    const started = await expectStatus<{ session: { id: number; type: string; status: string; counted_by: number } }>(
      await request("/api/stock/sessions", { method: "POST", cookie: buddy.cookie,
        body: { type: "stock", counted_by: outsider.userId, counted_by_name: "Someone Else" } }), 201);
    sessionId = started.session.id;
    expect(started.session).toMatchObject({ type: "stock", status: "open", counted_by: buddy.userId });
  });

  it("refuses a second open count of the same type and names the one that is open", async () => {
    const res = await request("/api/stock/sessions", { method: "POST", cookie: buddy.cookie, body: { type: "stock" } });
    const body = await expectStatus<{ error: string; session: { id: number } }>(res, 409);
    expect(body.session.id).toBe(sessionId);
    expect(body.error).toMatch(/already open/i);
  });

  it("saves a count and says how short that item is, and tells open screens", async () => {
    const heard = socket.waitFor((msg) => msg.type === "stock-count");
    const saved = await expectStatus<{ count: { quantity: number }; shortage: { counted: number; short: number } | null }>(
      await request(`/api/stock/sessions/${sessionId}/counts`, { method: "PUT", cookie: buddy.cookie, body: { item_id: itemA, quantity: 4 } }), 200);
    expect(saved.count.quantity).toBe(4);
    expect(saved.shortage).toMatchObject({ counted: 4, short: 6 });
    await heard;

    await expectStatus(await request(`/api/stock/sessions/${sessionId}/counts`, { method: "PUT", cookie: buddy.cookie, body: { item_id: itemB, quantity: 2 } }), 200);
    const corrected = await expectStatus<{ shortage: { short: number } | null }>(
      await request(`/api/stock/sessions/${sessionId}/counts`, { method: "PUT", cookie: buddy.cookie, body: { item_id: itemB, quantity: 2 } }), 200);
    expect(corrected.shortage?.short).toBe(4);
  });

  it("refuses a count for a negative or fractional quantity", async () => {
    for (const quantity of [-1, 2.5]) {
      const res = await request(`/api/stock/sessions/${sessionId}/counts`, { method: "PUT", cookie: buddy.cookie, body: { item_id: itemA, quantity } });
      expect(res.status, String(quantity)).toBeGreaterThanOrEqual(400);
      expect(res.status, String(quantity)).toBeLessThan(500);
    }
  });
});

describe("finishing a count", () => {
  let first: Order[];

  it("sends one request per supplier below par, each with its own Slack message, and tells open screens", async () => {
    const heard = socket.waitFor((msg) => msg.type === "stock-order");
    const finished = await expectStatus<{ message: string }>(
      await request(`/api/stock/sessions/${sessionId}/finish`, { method: "POST", cookie: buddy.cookie }), 200);
    sessionFinished = true;
    expect(finished.message).toMatch(/sent to slack/i);
    await heard;

    first = await requestedOrders(buddy.cookie);
    expect(first.map((order) => order.supplier).sort()).toEqual([SUPPLIER_A, SUPPLIER_B].sort());
    const stamps = first.map((order) => order.slack_message_ts);
    expect(stamps.every((stamp) => typeof stamp === "string" && stamp.length > 0)).toBe(true);
    expect(new Set(stamps).size).toBe(first.length);
  });

  it("puts the shortfall on the request and leaves out an item with no par", async () => {
    const a = first.find((order) => order.supplier === SUPPLIER_A)!;
    expect(a.lines).toHaveLength(1);
    expect(a.lines[0]).toMatchObject({ item_id: itemA, counted: 4, requested: 6, ordered: 0, received: 0, outstanding: 0 });
    expect(first.flatMap((order) => order.lines.map((line) => line.item_id))).not.toContain(itemNoPar);
    expect(first.find((order) => order.supplier === SUPPLIER_B)!.lines[0]).toMatchObject({ item_id: itemB, counted: 2, requested: 4 });
  });

  it("serves the same shortfall from the server that the count produced", async () => {
    const page = await expectStatus<{ session_id: number; shortfall: { item: { id: number }; counted: number; short: number }[] }>(
      await request("/api/stock/shortfall?type=stock", { cookie: buddy.cookie }), 200);
    expect(page.session_id).toBe(sessionId);
    const mine = page.shortfall.filter(({ item }) => [itemA, itemB, itemNoPar].includes(item.id));
    expect(mine.map(({ item, counted, short }) => [item.id, counted, short]).sort()).toEqual([[itemA, 4, 6], [itemB, 2, 4]].sort());
  });

  it("is idempotent: finishing again sends and creates nothing more", async () => {
    const again = await expectStatus<{ message: string }>(
      await request(`/api/stock/sessions/${sessionId}/finish`, { method: "POST", cookie: buddy.cookie }), 200);
    expect(again.message).toMatch(/already finished/i);
    const after = await requestedOrders(buddy.cookie);
    expect(after.map((order) => [order.id, order.slack_message_ts])).toEqual(first.map((order) => [order.id, order.slack_message_ts]));
  });

  it("no longer accepts a count into the finished session", async () => {
    const res = await request(`/api/stock/sessions/${sessionId}/counts`, { method: "PUT", cookie: buddy.cookie, body: { item_id: itemA, quantity: 9 } });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

describe("placing and receiving", () => {
  let order: Order;
  let line: Line;

  it("lets an admin place a request, and not the grant holder", async () => {
    order = (await requestedOrders(adminCookie)).find((candidate) => candidate.supplier === SUPPLIER_A)!;
    line = order.lines[0];
    const body = { status: "placed", lines: [{ order_line_id: line.id, ordered: 6 }] };
    expect((await request(`/api/orders/${order.id}`, { method: "PATCH", cookie: buddy.cookie, body })).status).toBe(403);
    const placed = await expectStatus<{ order: Order }>(await request(`/api/orders/${order.id}`, { method: "PATCH", cookie: adminCookie, body }), 200);
    expect(placed.order).toMatchObject({ status: "placed", outstanding: 6 });
  });

  it("records a partial delivery as the grant holder, leaves the rest outstanding, and tells open screens", async () => {
    const heard = socket.waitFor((msg) => msg.type === "stock-order");
    const delivered = await expectStatus<{ order: Order }>(
      await request(`/api/orders/${order.id}/deliveries`, { method: "POST", cookie: buddy.cookie, body: { notes: "first pallet", lines: [{ order_line_id: line.id, quantity: 2 }] } }), 201);
    expect(delivered.order.status).toBe("placed");
    expect(delivered.order.outstanding).toBe(4);
    expect(delivered.order.lines[0]).toMatchObject({ ordered: 6, received: 2, outstanding: 4 });
    await heard;
  });

  it("refuses to receive more than is outstanding and changes nothing", async () => {
    const res = await request(`/api/orders/${order.id}/deliveries`, { method: "POST", cookie: buddy.cookie, body: { lines: [{ order_line_id: line.id, quantity: 5 }] } });
    const body = await expectStatus<{ error: string }>(res, 409);
    expect(body.error).toMatch(/outstanding/i);
    const current = (await expectStatus<{ orders: Order[] }>(await request("/api/orders?status=placed", { cookie: buddy.cookie }), 200)).orders.find((o) => o.id === order.id)!;
    expect(current).toMatchObject({ status: "placed", outstanding: 4 });
  });

  it("completes the order only when the last of it arrives", async () => {
    const done = await expectStatus<{ order: Order }>(
      await request(`/api/orders/${order.id}/deliveries`, { method: "POST", cookie: buddy.cookie, body: { lines: [{ order_line_id: line.id, quantity: 4 }] } }), 201);
    expect(done.order).toMatchObject({ status: "received", outstanding: 0 });
  });
});

describe("soiled linen", () => {
  it("records the report and changes no order or shortfall", async () => {
    const snapshot = async () => JSON.stringify([
      (await expectStatus(await request("/api/orders", { cookie: buddy.cookie }), 200)),
      (await expectStatus(await request("/api/stock/shortfall?type=stock", { cookie: buddy.cookie }), 200)),
    ]);
    const before = await snapshot();
    const reference = uniqueName("DEL");
    const filed = await expectStatus<{ report: { id: number; pieces: number; reported_by: number } }>(
      await request("/api/soiled-linen", { method: "POST", cookie: buddy.cookie, body: { arrival_date: "2026-12-08", sheet_type: "plain", pieces: 3, delivery_reference: reference } }), 201);
    expect(filed.report).toMatchObject({ pieces: 3, reported_by: buddy.userId });
    const listed = (await expectStatus<{ reports: { id: number; delivery_reference: string | null }[] }>(await request("/api/soiled-linen", { cookie: buddy.cookie }), 200)).reports;
    expect(listed.find((report) => report.id === filed.report.id)?.delivery_reference).toBe(reference);
    expect(await snapshot()).toBe(before);
  });

  it("refuses a report with no pieces", async () => {
    const res = await request("/api/soiled-linen", { method: "POST", cookie: buddy.cookie, body: { arrival_date: "2026-12-08", sheet_type: "plain", pieces: 0 } });
    expect(res.status).toBe(400);
  });
});

describe("taking access away", () => {
  it("closes every route again the moment an admin turns the grant off", async () => {
    expect((await request("/api/stock/items", { cookie: buddy.cookie })).status).toBe(200);
    await setAccess(adminCookie, buddy.userId, false);
    expect((await request("/api/stock/items", { cookie: buddy.cookie })).status).toBe(403);
    expect((await request("/api/orders", { cookie: buddy.cookie })).status).toBe(403);
  });
});
