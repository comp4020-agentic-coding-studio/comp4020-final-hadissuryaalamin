import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";
import fastify from "fastify";
import stockRoutes from "./api/stock.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "./auth/index.ts";
import { createConnection } from "./db/connection.ts";

const read = (file: string) => readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8");
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

it("shows the server shortfall for the same session the route returns", async () => {
  vi.stubEnv("SESSION_SECRET", "stock-ui-shortfall-fixture");
  const db = createConnection(":memory:");
  db.exec(`INSERT INTO users (id, username, password_hash, role) VALUES (7, 'Dani', 'hash', 'admin');
    INSERT INTO stock_items (id, name, category, stocktake_type, par) VALUES
      (1, 'Paper', 'Cleaning', 'stock', 8), (2, 'Sheet', 'Capital Linen', 'capital_linen', 10);
    INSERT INTO stocktake_sessions (id, type, status, finished_at) VALUES
      (1, 'stock', 'finished', '2026-12-01'), (2, 'capital_linen', 'finished', '2026-12-08'),
      (3, 'stock', 'finished', '2026-12-07');
    INSERT INTO stock_counts (session_id, item_id, quantity) VALUES (1, 1, 2), (2, 2, 9), (3, 1, 5);`);
  const app = fastify();
  app.register(stockRoutes, { db });
  const headers = { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken({ user_id: 7, role: "admin" }))}` };
  const dom = new JSDOM(read("stock.html"), { url: "http://localhost/stock.html", runScripts: "outside-only" });
  try {
    const url = "/api/stock/shortfall?type=stock";
    expect((await app.inject({ url })).statusCode).toBe(401);
    const result = await app.inject({ url, headers });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ session_id: 3, shortfall: [{ counted: 5, short: 3 }] });
    expect((await app.inject({ url: "/api/stock/shortfall?type=capital_linen", headers })).json()).toMatchObject({ session_id: 2 });
    const fetch = vi.fn(async (path: string) => {
      if (path.startsWith("/api/me")) return { ok: true, json: async () => ({ user_id: 7, username: "Dani", role: "admin" }) };
      const res = await app.inject({ url: path, headers });
      return { ok: res.statusCode === 200, status: res.statusCode, json: async () => res.json() };
    });
    Object.assign(dom.window, { fetch, onRealtime: vi.fn() });
    dom.window.eval(read("shell.js"));
    dom.window.eval(read("stock.js"));
    await vi.waitFor(() => expect(dom.window.document.querySelector("#stock-shortfall li")?.textContent).toBe("Paper · 3 short (par 8, counted 5)"));
    expect(fetch).toHaveBeenCalledWith(url, expect.anything());
    expect(dom.window.document.querySelector<HTMLElement>("#stock-review")?.hidden).toBe(false);
  } finally { dom.window.close(); await app.close(); db.close(); vi.unstubAllEnvs(); }
});

async function page(open: boolean, { fail, now, hostile = false, schedule = null }: {
  fail?: "forbidden" | "offline" | "proxy"; now?: string; hostile?: boolean; schedule?: { type: string; before?: string } | null;
} = {}) {
  const dom = new JSDOM(read("stock.html"), { url: "http://localhost/stock.html", runScripts: "outside-only" });
  const items = [
    { id: 1, name: "Paper", category: "Cleaning", par: 8 },
    { id: 2, name: "<img onerror=alert(1)>", category: hostile ? "<script>category</script>" : "Consumables", par: null },
  ];
  let session = open ? { id: 5, counted_by: hostile ? 8 : 7, counter_name: hostile ? "<img src=x onerror=alert(1)>" : "Counter", counts: [{ item_id: 1, quantity: 4 }] } : null;
  const handlers = new Map<string, (data: unknown) => void>();
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    let payload: unknown;
    if (url.startsWith("/api/me")) payload = { user_id: 7, username: "Dani", role: "cleaner", rank: "normal" };
    else if (url.startsWith("/api/stock/items?")) {
      const failure = fail;
      fail = undefined;
      if (failure === "offline") throw new TypeError("Failed to fetch");
      if (failure === "proxy") return { status: 502, ok: false, json: async () => { throw new SyntaxError("Unexpected token '<'"); } };
      if (failure === "forbidden") return { status: 403, ok: false, json: async () => ({ error: "You do not have access to this tool." }) };
      payload = { items };
    } else if (url === "/api/stock/sessions") {
      session = { id: 5, counted_by: 7, counter_name: "Dani", counts: [] };
      payload = { session };
    }
    else if (url.startsWith("/api/stock/sessions/current?")) payload = { session, schedule, shortfall: [{ item: items[0], counted: 4, short: 4 }] };
    else if (url.startsWith("/api/stock/shortfall?")) payload = { session_id: null, shortfall: [] };
    else if (url.endsWith("/counts")) {
      const { item_id, quantity } = JSON.parse(init!.body as string);
      session!.counts = [{ item_id, quantity }];
      payload = { count: { item_id, quantity }, shortage: { item: items[0], counted: quantity, short: 8 - quantity } };
    } else if (url.endsWith("/finish")) {
      session = null;
      payload = { session: { id: 5, status: "finished" }, message: "Stocktake finished.", orders: [], requests: [] };
    } else throw new Error(`Unexpected request ${url}`);
    return { status: 200, ok: true, json: async () => payload };
  });
  Object.assign(dom.window, { fetch, onRealtime: (name: string, handler: (data: unknown) => void) => handlers.set(name, handler) });
  if (now) {
    const timestamp = Date.parse(now);
    Object.assign(dom.window, { Date: class extends Date { constructor() { super(timestamp); } } });
  }
  dom.window.eval(read("shell.js"));
  dom.window.eval(read("stock.js"));
  await settle();
  return { dom, document: dom.window.document, fetch, handlers };
}

it("shows par, saved counts and the signed-in counter, then saves an edit before finishing", async () => {
  const { dom, document, fetch } = await page(true);
  try {
    expect(document.querySelector("#stock-session-status")?.textContent).toContain("Dani");
    expect(document.querySelector('#shell-nav a[href="/stock.html"]')?.getAttribute("aria-current")).toBe("page");
    expect(document.querySelector("#stock-items")?.textContent).toContain("Par 8");
    expect(document.querySelector("#stock-items img")).toBeNull();
    expect(document.querySelector("#stock-shortfall")?.textContent).toContain("4 short");
    const input = document.querySelector<HTMLInputElement>('#stock-items input[aria-label="Count for Paper"]')!;
    expect(input.value).toBe("4");
    input.value = "5";
    input.dispatchEvent(new dom.window.Event("change"));
    await settle();
    expect(fetch).toHaveBeenCalledWith("/api/stock/sessions/5/counts", expect.objectContaining({ body: JSON.stringify({ item_id: 1, quantity: 5 }) }));
    expect(document.querySelector("#stock-shortfall")?.textContent).toContain("3 short");
    document.querySelector<HTMLButtonElement>("#finish-stock")!.click();
    await settle();
    expect(document.querySelector("#stock-result")?.textContent).toContain("Stocktake finished.");
  } finally { dom.window.close(); }
});

it("renders counter and category as literal text", async () => {
  const { dom, document } = await page(true, { hostile: true });
  try {
    expect(document.querySelector("#stock-session-status")?.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(document.querySelector("#stock-category")?.textContent).toContain("<script>category</script>");
    expect(document.querySelector("#stock-items")?.textContent).toContain("<script>category</script>");
    expect(document.querySelector("#stock-session-status img, #stock-category script, #stock-items script")).toBeNull();
  } finally { dom.window.close(); }
});

it.each([
  ["forbidden", "You do not have access to this tool."], ["offline", "The stocktake could not be updated. Try again."],
  ["proxy", "The stocktake could not be updated. Try again."],
] as const)(
  "shows a useful error and reloads after a %s stock fetch", async (fail, message) => {
    const { dom, document } = await page(false, { fail });
    try {
      const error = document.querySelector<HTMLElement>("#stock-error")!;
      const retry = document.querySelector<HTMLButtonElement>("#stock-reload")!;
      const workspace = document.querySelector<HTMLElement>("#stock-workspace")!;
      expect(error.hidden).toBe(false);
      expect(error.textContent).toBe(message);
      expect(retry.hidden).toBe(false);
      expect(workspace.hidden).toBe(true);
      retry.click();
      await settle();
      expect(error.hidden).toBe(true);
      expect(workspace.hidden).toBe(false);
    } finally { dom.window.close(); }
  },
);

it("uses the server's scheduled type even when the browser clock reads Friday", async () => {
  const { dom, document } = await page(false, { now: "2026-12-11T00:00:00Z", schedule: { type: "stock" } });
  try {
    expect(document.querySelector("#stock-schedule")?.textContent).toContain("Scheduled today: Stock");
    expect(document.querySelector<HTMLElement>("#stock-off-schedule")?.hidden).toBe(true);
  } finally { dom.window.close(); }
});

it("shows Friday as off-schedule and still lets the counter start and save", async () => {
  const { dom, document, fetch } = await page(false, { now: "2026-12-11T00:00:00Z" });
  try {
    const notice = document.querySelector<HTMLElement>("#stock-off-schedule")!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("Off-schedule count");
    document.querySelector<HTMLButtonElement>("#start-stock")!.click();
    await settle();
    expect(fetch).toHaveBeenCalledWith("/api/stock/sessions", expect.objectContaining({ method: "POST", body: '{"type":"stock"}' }));
    const input = document.querySelector<HTMLInputElement>('#stock-items input[aria-label="Count for Paper"]')!;
    input.value = "3";
    input.dispatchEvent(new dom.window.Event("change"));
    await settle();
    expect(fetch).toHaveBeenCalledWith("/api/stock/sessions/5/counts", expect.objectContaining({ method: "PUT", body: '{"item_id":1,"quantity":3}' }));
  } finally { dom.window.close(); }
});

it("renders a read-only catalogue with a Start session action when no count is open", async () => {
  const { dom, document, handlers } = await page(false);
  try {
    expect(document.querySelectorAll("#stock-items input")).toHaveLength(0);
    expect(document.querySelector<HTMLButtonElement>("#start-stock")?.hidden).toBe(false);
    expect(document.querySelector<HTMLButtonElement>("#finish-stock")?.hidden).toBe(true);
    expect(handlers.has("stock-count")).toBe(true);
    expect(handlers.has("stock-order")).toBe(true);
  } finally { dom.window.close(); }
});
