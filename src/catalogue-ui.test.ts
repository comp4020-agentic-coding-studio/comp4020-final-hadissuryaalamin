import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import fastify from "fastify";
import stockRoutes from "./api/stock.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "./auth/index.ts";
import { createConnection } from "./db/connection.ts";
import type { Role } from "./db/types.ts";
import { grantTool } from "./tools/access.ts";

const read = (file: string) => readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8");
const hostileName = "<img src=x onerror=alert(1)>";
const hostileSupplier = "<script>alert(1)</script>";
const cleanup: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

async function page({ role = "admin", offline = false }: { role?: Role; offline?: boolean } = {}) {
  vi.stubEnv("SESSION_SECRET", "catalogue-ui-fixture");
  const db = createConnection(":memory:");
  cleanup.push(() => { db.close(); });
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'Dani', 'hash', ?)").run(role);
  if (role === "cleaner") await grantTool(db, 1, "stocktake-delivery", "sr_buddy");
  db.exec(`INSERT INTO stock_items (id, name, category, stocktake_type, par, par_unit, supplier, unit, active) VALUES
    (1, 'Paper', 'Cleaning', 'stock', 8, NULL, NULL, 'cases', 1),
    (2, '${hostileName}', 'Consumables', 'stock', NULL, NULL, '${hostileSupplier}', NULL, 1),
    (3, 'Sheet', 'Capital Linen', 'capital_linen', 10, 'bundles', 'Linen Co', NULL, 1),
    (4, 'Old mop', 'Cleaning', 'stock', 2, NULL, 'Local', NULL, 0)`);
  const app = fastify();
  app.register(stockRoutes, { db });
  cleanup.push(() => app.close());
  const headers = { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken({ user_id: 1, role }))}` };
  const dom = new JSDOM(read("catalogue.html"), { url: "http://localhost/catalogue.html", runScripts: "outside-only" });
  cleanup.push(() => dom.window.close());
  const { document } = dom.window;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/me?profile=1") return { ok: true, json: async () => ({ user_id: 1, username: "Dani", role }) };
    if (offline) {
      offline = false;
      throw new TypeError("Failed to fetch");
    }
    const res = await app.inject({
      url,
      method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH",
      headers: { ...headers, ...Object.fromEntries(new Headers(init?.headers)) },
      payload: init?.body as string | undefined,
    });
    return { ok: res.statusCode < 400, status: res.statusCode, json: async () => res.json() };
  });
  Object.assign(dom.window, { fetch });
  dom.window.eval(read("shell.js"));
  dom.window.eval(read("catalogue.js"));

  const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const names = () => [...document.querySelectorAll("#catalogue-items tr:not([hidden]) th")].map((name) => name.textContent);
  const change = (selector: string, value: string) => {
    const control = find<HTMLInputElement | HTMLSelectElement>(selector);
    control.value = value;
    control.dispatchEvent(new dom.window.Event(control.type === "search" ? "input" : "change"));
  };
  const edit = (name: string) => {
    const row = [...document.querySelectorAll("#catalogue-items tr")].find((row) => row.querySelector("th")?.textContent === name);
    row?.querySelector("button")?.click();
    return find<HTMLFormElement>(".catalogue-form");
  };
  return { app, db, document, headers, find, names, change, edit, fetch };
}

it("renders the API rows with their details and keeps hostile catalogue fields as text", async () => {
  const { document, find, names } = await page();
  await vi.waitFor(() => expect(names()).toEqual(["Old mop", "Paper", hostileName]));
  const paper = [...document.querySelectorAll("#catalogue-items tr")].find((row) => row.querySelector("th")?.textContent === "Paper");
  expect([...paper!.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
    "Cleaning", "8", "Supplier not set", "cases", "Active", "Edit",
  ]);
  expect(find("#catalogue-items").textContent).toContain(hostileSupplier);
  expect(document.querySelector("#catalogue-items img, #catalogue-items script")).toBeNull();
  expect(find("#shell-nav a[href='/catalogue.html']").getAttribute("aria-current")).toBe("page");
});

it("filters by missing supplier, type, category and partial item name", async () => {
  const { change, find, names } = await page();
  await vi.waitFor(() => expect(names()).toHaveLength(3));
  find<HTMLInputElement>("#catalogue-unassigned").click();
  expect(names()).toEqual(["Paper"]);
  find<HTMLInputElement>("#catalogue-unassigned").click();
  change("#catalogue-category", "Consumables");
  expect(names()).toEqual([hostileName]);
  change("#catalogue-type", "capital_linen");
  expect(names()).toEqual(["Sheet"]);
  expect(find("#catalogue-items tr:not([hidden])").textContent).toContain("10 bundles");
  change("#catalogue-search", "HeE");
  expect(names()).toEqual(["Sheet"]);
  change("#catalogue-search", "Mop");
  expect(names()).toEqual([]);
});

it("keeps a refused edit open and shows the server's validation message", async () => {
  const { db, edit, names } = await page();
  await vi.waitFor(() => expect(names()).toContain("Paper"));
  const form = edit("Paper");
  form.querySelector<HTMLInputElement>("[name=par]")!.value = "1000001";
  form.querySelector<HTMLButtonElement>("[type=submit]")!.click();
  await vi.waitFor(() => expect(form.querySelector("[role=alert]")?.textContent)
    .toBe("Par must be a whole number from 0 to 1,000,000, or left empty."));
  expect(form.querySelector<HTMLInputElement>("[name=par]")?.value).toBe("1000001");
  expect(db.prepare("SELECT par FROM stock_items WHERE id = 1").get()).toEqual({ par: 8 });
});

it("shows a legible failed-fetch message and lets the admin retry", async () => {
  const { find, names } = await page({ offline: true });
  const retry = find<HTMLButtonElement>("#catalogue-retry");
  await vi.waitFor(() => expect(retry.hidden).toBe(false));
  expect(find("#catalogue-error").textContent).toBe("Could not load the catalogue. Try again.");
  retry.click();
  await vi.waitFor(() => expect(names()).toContain("Paper"));
  expect(retry.hidden).toBe(true);
  expect(find("#catalogue-error").hidden).toBe(true);
});

it("saves sparse edits, retires the item in place and adds through the stock routes", async () => {
  const { db, edit, fetch, find, names } = await page();
  await vi.waitFor(() => expect(names()).toContain("Paper"));
  const form = edit("Paper");
  form.querySelector<HTMLInputElement>("[name=supplier]")!.value = "Local";
  form.querySelector<HTMLInputElement>("[name=active]")!.checked = false;
  form.querySelector<HTMLButtonElement>("[type=submit]")!.click();
  await vi.waitFor(() => expect(find("#catalogue-feedback").textContent).toBe("Item saved."));
  expect(fetch).toHaveBeenCalledWith("/api/stock/items/1", expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ supplier: "Local", active: false }),
  }));
  expect(db.prepare("SELECT supplier, active FROM stock_items WHERE id = 1").get()).toEqual({ supplier: "Local", active: 0 });
  expect(find("#catalogue-items").textContent).toContain("Retired");

  find<HTMLButtonElement>("#catalogue-add").click();
  const add = find<HTMLFormElement>(".catalogue-form");
  add.querySelector<HTMLInputElement>("[name=name]")!.value = "Sponge";
  add.querySelector<HTMLInputElement>("[name=category]")!.value = "Cleaning";
  add.querySelector<HTMLButtonElement>("[type=submit]")!.click();
  await vi.waitFor(() => expect(names()).toContain("Sponge"));
  expect(fetch).toHaveBeenCalledWith("/api/stock/items", expect.objectContaining({ method: "POST" }));
  expect(db.prepare("SELECT active FROM stock_items WHERE name = 'Sponge'").get()).toEqual({ active: 1 });
});

it("keeps the catalogue link and editor away from SR Buddies and refuses their writes", async () => {
  const { app, document, find, headers, fetch } = await page({ role: "cleaner" });
  await vi.waitFor(() => expect(find("#catalogue-error").textContent).toBe("Only admins can manage the catalogue."));
  expect(document.querySelector(".app a[href='/catalogue.html'], .mobile-nav a[href='/catalogue.html']")).toBeNull();
  expect(find("#catalogue-workspace").hidden).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await app.inject({ method: "PATCH", url: "/api/stock/items/1", headers, payload: { active: false } })).statusCode).toBe(403);
});
