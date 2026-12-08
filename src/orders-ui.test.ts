import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";

const read = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const line = { id: 7, item_name: "Towels", requested: 8, ordered: 6, received: 2, outstanding: 4 };
const orders = [
  { id: 1, reference: "ST-1", supplier: "Local", status: "draft", lines: [{ ...line, ordered: 0, received: 0, outstanding: 0 }] },
  { id: 2, reference: "ST-2", supplier: "Linen Co", status: "placed", lines: [line] },
  { id: 3, reference: "ST-3", supplier: "Other", status: "received", lines: [{ ...line, received: 6, outstanding: 0 }] },
];

async function page(role: "admin" | "cleaner", { orders: records = orders, reports = [] as unknown[], fail }: {
  orders?: typeof orders; reports?: unknown[]; fail?: "forbidden" | "offline";
} = {}) {
  const dom = new JSDOM(read("orders.html"), { url: "http://localhost/orders.html", runScripts: "outside-only" });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    let data: unknown;
    if (url === "/api/me?profile=1") data = { username: "Dani", role };
    else if (url === "/api/orders") {
      const failure = fail;
      fail = undefined;
      if (failure === "offline") throw new TypeError("Failed to fetch");
      if (failure === "forbidden") return { status: 403, ok: false, json: async () => ({ error: "You do not have access to this tool." }) };
      data = { orders: records };
    } else if (url === "/api/soiled-linen") data = { reports };
    else if (url.endsWith("/deliveries")) data = { order: { ...orders[2], id: 2, reference: "ST-2" } };
    else throw new Error(`Unexpected ${init?.method ?? "GET"} ${url}`);
    return { ok: true, status: 200, json: async () => data };
  });
  Object.assign(dom.window, { fetch, onRealtime: vi.fn() });
  dom.window.eval(read("shell.js"));
  dom.window.eval(read("orders.js"));
  await settle();
  return { dom, document: dom.window.document, fetch };
}

it("groups orders, expands each placed order's totals, and puts report filing below the order lists", async () => {
  const { dom, document } = await page("admin");
  try {
    expect(document.querySelector("#orders-waiting")?.textContent).toContain("ST-1");
    expect(document.querySelector("#orders-placed")?.textContent).toContain("ST-2");
    expect(document.querySelector("#orders-completed")?.textContent).toContain("ST-3");
    const details = document.querySelector<HTMLDetailsElement>("#orders-placed details")!;
    expect(details.open).toBe(false);
    details.querySelector("summary")!.click();
    expect(details.open).toBe(true);
    expect([...details.querySelectorAll("dt")].map((item) => item.textContent)).toEqual(["Requested", "Ordered", "Received", "Outstanding"]);
    expect([...details.querySelectorAll("dd")].map((item) => item.textContent)).toEqual(["8", "6", "2", "4"]);
    expect(document.querySelector("#orders-waiting")?.textContent).toContain("Mark placed");
    const report = document.querySelector("#soiled-report")!;
    expect(report.compareDocumentPosition(details) & dom.window.Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(report.textContent).toMatch(/changes no stock counts, orders or deliveries/i);
  } finally { dom.window.close(); }
});

it("renders order and linen report text without interpreting it as HTML", async () => {
  const hostile = (field: string) => `<img src=x onerror=alert(1)><script>${field}</script>`;
  const { dom, document } = await page("admin", {
    orders: [{ ...orders[1], supplier: hostile("supplier"), lines: [{ ...line, item_name: hostile("item_name") }] }],
    reports: [{ arrival_date: "2026-12-08", sheet_type: "plain", pieces: 1, notes: hostile("notes"), delivery_reference: hostile("reference") }],
  });
  try {
    const workspace = document.querySelector("#orders-workspace")!;
    for (const field of ["supplier", "item_name", "notes", "reference"]) expect(workspace.textContent).toContain(hostile(field));
    expect(workspace.querySelector("img, script")).toBeNull();
  } finally { dom.window.close(); }
});

it.each([["forbidden", "You do not have access to this tool."], ["offline", "Orders are unavailable. Try again."]] as const)(
  "shows a useful error and reloads after a %s orders fetch", async (fail, message) => {
    const { dom, document } = await page("cleaner", { fail });
    try {
      const error = document.querySelector<HTMLElement>("#orders-error")!;
      const retry = document.querySelector<HTMLButtonElement>("#orders-reload")!;
      const workspace = document.querySelector<HTMLElement>("#orders-workspace")!;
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

it("lets a granted cleaner receive while hiding placement controls and rejecting over-receipt locally", async () => {
  const { dom, document, fetch } = await page("cleaner");
  try {
    expect(document.querySelector("#orders-waiting")?.textContent).not.toMatch(/Mark placed|Save quantities|Cancel order/);
    expect(document.querySelector('#shell-nav a[href="/orders.html"]')?.getAttribute("aria-current")).toBe("page");
    const form = document.querySelector<HTMLFormElement>("#orders-placed form")!;
    const quantity = form.querySelector<HTMLInputElement>('input[aria-label="Received quantity for Towels"]')!;
    quantity.value = "5";
    form.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
    await settle();
    expect(form.closest("details")?.textContent).toContain("Only 4 outstanding for Towels");
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/deliveries"))).toBe(false);
    quantity.value = "4";
    form.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
    await settle();
    expect(fetch).toHaveBeenCalledWith("/api/orders/2/deliveries", expect.objectContaining({
      method: "POST", body: JSON.stringify({ lines: [{ order_line_id: 7, quantity: 4 }], notes: "" }),
    }));
  } finally { dom.window.close(); }
});
