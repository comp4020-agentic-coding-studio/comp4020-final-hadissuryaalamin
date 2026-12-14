import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "request-view.js", "orders.js"].map((name) =>
  readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  orders: any;
  view: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
}

let open: Harness | null = null;

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function harness(): Harness {
  const dom = new JSDOM(
    '<!doctype html><html><body><main id="stocktake-orders" class="st-page"></main></body></html>',
    { url: "http://localhost/stocktake-orders.html", runScripts: "outside-only" },
  );
  for (const source of SOURCES) dom.window.eval(source);
  const fetchMock = vi.fn(async () => jsonResponse(200, {}));
  (dom.window as any).fetch = fetchMock;
  const h = {
    dom,
    orders: (dom.window as any).StocktakeOrders,
    view: (dom.window as any).StocktakeRequestView,
    root: dom.window.document.getElementById("stocktake-orders") as HTMLElement,
    fetchMock,
  };
  open = h;
  return h;
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    po_number: "PO-0007",
    supplier_id: 3,
    supplier_name: "Capital Linen",
    status: "pending",
    partly_received: false,
    line_count: 3,
    created_at: "2026-12-17T00:00:00.000Z",
    decided_at: null,
    reject_reason: null,
    ...overrides,
  };
}

function line(overrides: Record<string, unknown> = {}) {
  return {
    id: 21,
    item_id: 1,
    name: "Toilet Paper",
    count_unit: "box",
    image_id: null,
    price: 12.5,
    requested: 19,
    confirmed: 15,
    received: 14,
    received_by: { user_id: 2, username: "sam" },
    received_at: "2026-12-18T00:00:00.000Z",
    expected: 15,
    short: 1,
    finished: true,
    drop_reason: null,
    source_count_id: 7,
    shelf: 8,
    storage: 31,
    incoming: 0,
    par: 58,
    high_to_pct: 15,
    cover_pct: 0,
    effective_par: 58,
    adjustments: [
      { at: "2026-12-17T02:00:00.000Z", by: { user_id: 3, username: "pat" }, from: 19, to: 15, reason: "Supplier out of stock", image_id: 90 },
    ],
    ...overrides,
  };
}

function detail(overrides: Record<string, unknown> = {}) {
  return {
    ...summary({ status: "received", decided_at: "2026-12-17T01:00:00.000Z" }),
    count_id: 7,
    count_date: "2026-12-17",
    decided_by: { user_id: 3, username: "pat" },
    replaced_by: null,
    latest_request_id: null,
    read_only: false,
    lines: [
      line(),
      line({ id: 22, item_id: 2, name: "Tissue", requested: 15, confirmed: 15, received: 15, short: 0, adjustments: [] }),
      line({ id: 23, item_id: 3, name: "Paper Towel", requested: 7, confirmed: null, received: null, short: 0, finished: true, drop_reason: "Supplier no longer stocks this size.", adjustments: [] }),
    ],
    timeline: [
      { at: "2026-12-17T00:00:00.000Z", action: "create-request", by: { user_id: 2, username: "sam" }, text: "Request created, PO-0007" },
      { at: "2026-12-17T01:00:00.000Z", action: "approve-request", by: { user_id: 3, username: "pat" }, text: "Approved, Paper Towel dropped" },
    ],
    ...overrides,
  };
}

function listResponse(overrides: Record<string, unknown> = {}) {
  return {
    requests: [summary(), summary({ id: 12, po_number: "PO-0008", supplier_name: "Who Gives A Crap", line_count: 3 })],
    counts: { pending: 3, incoming: 2 },
    next_before: null,
    ...overrides,
  };
}

function mount(h: Harness, options: Record<string, unknown> = {}) {
  return h.orders.mount({ root: h.root, document: h.dom.window.document, ...options });
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("S6 orders list", () => {
  it("defaults Purchasing to Pending and the other roles to All", () => {
    const { orders } = harness();
    expect(orders.defaultStatusFor("purchasing")).toBe("pending");
    expect(orders.defaultStatusFor("storekeeper")).toBe("all");
    expect(orders.defaultStatusFor("admin")).toBe("all");
  });

  it("shows the tabs with pending and incoming totals", () => {
    const h = harness();
    const html = h.orders.listHtml(listResponse(), { status: "pending", query: "", role: "purchasing" });
    expect(html).toContain("Orders");
    expect(html).toContain("Pending 3");
    expect(html).toContain("Incoming 2");
    expect(html).toContain("History");
    expect(html).toContain("All");
  });

  it("renders a request card with its PO number, item count and status", () => {
    const h = harness();
    const html = h.orders.requestCardHtml(summary());
    expect(html).toContain("Capital Linen");
    expect(html).toContain("PO-0007");
    expect(html).toContain("3 items");
    expect(html).toContain("Pending");
    expect(html).toContain('data-action="open-request"');
  });

  it("marks a partly received request", () => {
    const h = harness();
    const html = h.orders.requestCardHtml(summary({ status: "incoming", partly_received: true }));
    expect(html).toContain("Partly received");
  });

  it("shows the No supplier list without a PO number", () => {
    const h = harness();
    const html = h.orders.requestCardHtml(summary({ po_number: null, supplier_id: null, supplier_name: null }));
    expect(html).toContain("No supplier");
    expect(html).toContain("No PO number");
  });

  it("shows an empty state", () => {
    const h = harness();
    const html = h.orders.listHtml(listResponse({ requests: [] }), { status: "pending", query: "", role: "purchasing" });
    expect(html).toContain("No requests");
  });

  it("keeps the list visible when a refresh fails", () => {
    const h = harness();
    const html = h.orders.listHtml(listResponse(), { status: "pending", query: "", role: "purchasing", error: "Orders could not refresh." });
    expect(html).toContain("Orders could not refresh.");
    expect(html).toContain("Capital Linen");
  });

  it("loads the role default and searches by PO number or supplier", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/stocktake/requests")) return jsonResponse(200, listResponse());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h, { role: "purchasing" });
    await controller.load();

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests?status=pending",
      expect.objectContaining({ method: "GET" }),
    );

    await controller.search("PO-0007");
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests?status=pending&q=PO-0007",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("opens a request and returns to the list", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/requests?status=pending") return jsonResponse(200, listResponse());
      if (url === "/api/stocktake/requests/11") return jsonResponse(200, detail());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h, { role: "purchasing" });
    await controller.load();

    await controller.openRequest(11);
    expect(controller.state.detail.id).toBe(11);
    expect(h.root.textContent).toContain("PO-0007");
    expect(h.root.textContent).toContain("Timeline");

    controller.back();
    expect(controller.state.detail).toBeNull();
    expect(h.root.textContent).toContain("Orders");
  });

  it("does not refresh over an active input", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/stocktake/requests")) return jsonResponse(200, listResponse());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h, { role: "purchasing" });
    await controller.load();
    const calls = h.fetchMock.mock.calls.length;

    const search = h.root.querySelector("#st-order-search") as HTMLInputElement;
    search.focus();
    await controller.refresh();

    expect(h.fetchMock.mock.calls.length).toBe(calls);
  });
});

describe("S10 finished request", () => {
  it("shows every quantity, dropped lines and reasons", () => {
    const h = harness();
    const html = h.view.detailHtml(detail(), { role: "storekeeper" });
    for (const heading of ["Requested", "Confirmed", "Received", "Short"]) {
      expect(html).toContain(heading);
    }
    expect(html).toContain("Dropped");
    expect(html).toContain("Reason: Supplier no longer stocks this size.");
    expect(html).toContain("PO-0007");
  });

  it("labels High TO and weekend cover on each line", () => {
    const h = harness();
    const html = h.view.detailHtml(
      detail({ lines: [line({ high_to_pct: 15, cover_pct: 10 })] }),
      { role: "admin" },
    );
    expect(html).toContain("High TO +15%");
    expect(html).toContain("Weekend cover +10%");
  });

  it("shows adjustment reasons and evidence", () => {
    const h = harness();
    const html = h.view.detailHtml(detail(), { role: "purchasing" });
    expect(html).toContain("Reduced from 19 to 15");
    expect(html).toContain("Supplier out of stock");
    expect(html).toContain("/api/stocktake/images/90");
  });

  it("shows the timeline with the PO number", () => {
    const h = harness();
    const html = h.view.detailHtml(detail(), { role: "admin" });
    expect(html).toContain("Timeline");
    expect(html).toContain("Request created, PO-0007");
    expect(html).toContain("Approved, Paper Towel dropped");
    expect(html).toContain("Thu 17 Dec");
  });

  it("keeps the historical snapshot and marks a missing price", () => {
    const h = harness();
    const html = h.view.detailHtml(detail({ lines: [line({ name: "Old Towel Name", count_unit: "bundle", price: null })] }), { role: "admin" });
    expect(html).toContain("Old Towel Name");
    expect(html).toContain("bundle");
    expect(html).toContain("No price");
  });

  it("explains the read-only No supplier list", () => {
    const h = harness();
    const html = h.view.detailHtml(detail({ po_number: null, supplier_id: null, supplier_name: null, read_only: true }), { role: "purchasing" });
    expect(html).toContain("No supplier");
    expect(html).toContain("Admin must assign a supplier");
  });

  it("escapes hostile supplier names", () => {
    const h = harness();
    const html = h.orders.requestCardHtml(summary({ supplier_name: '<img src=x onerror="alert(1)">' }));
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&" + "lt;img src=x");
  });

  it("renders item photo or No photo placeholder on S10 lines (FR-43)", () => {
    const h = harness();
    const html = h.view.detailHtml(
      detail({
        lines: [
          line({ id: 21, name: "With Photo", image_id: 42 }),
          line({ id: 22, name: "Without Photo", image_id: null }),
        ],
      }),
      { role: "admin" },
    );
    expect(html).toContain("/api/stocktake/images/42");
    expect(html).toContain('aria-label="No photo"');
  });
});
