import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";

const read = (file: string) => readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8");
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function page(open: boolean) {
  const dom = new JSDOM(read("stock.html"), { url: "http://localhost/stock.html", runScripts: "outside-only" });
  const items = [
    { id: 1, name: "Paper", category: "Cleaning", par: 8 },
    { id: 2, name: "<img onerror=alert(1)>", category: "Consumables", par: null },
  ];
  let session = open ? { id: 5, counted_by: 7, counter_name: "Counter", counts: [{ item_id: 1, quantity: 4 }] } : null;
  const handlers = new Map<string, (data: unknown) => void>();
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    let payload: unknown;
    if (url.startsWith("/api/me")) payload = { user_id: 7, username: "Dani", role: "cleaner", rank: "normal" };
    else if (url.startsWith("/api/stock/items?")) payload = { items };
    else if (url.startsWith("/api/stock/sessions/current?")) payload = { session };
    else if (url.endsWith("/counts")) {
      const { item_id, quantity } = JSON.parse(init!.body as string);
      session!.counts = [{ item_id, quantity }];
      payload = { count: { item_id, quantity } };
    } else if (url.endsWith("/finish")) {
      session = null;
      payload = { session: { id: 5, status: "finished" }, message: "Stocktake finished.", orders: [], requests: [] };
    } else throw new Error(`Unexpected request ${url}`);
    return { status: 200, ok: true, json: async () => payload };
  });
  Object.assign(dom.window, { fetch, onRealtime: (name: string, handler: (data: unknown) => void) => handlers.set(name, handler) });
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
