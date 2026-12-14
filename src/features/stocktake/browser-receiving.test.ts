import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "request-view.js", "purchasing.js", "receiving.js", "orders.js"].map(
  (name) => readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  receiving: any;
  orders: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
  onBackToCount: ReturnType<typeof vi.fn>;
  onChanged: ReturnType<typeof vi.fn>;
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
  const onBackToCount = vi.fn();
  const onChanged = vi.fn();
  const h = {
    dom,
    receiving: (dom.window as any).StocktakeReceiving,
    orders: (dom.window as any).StocktakeOrders,
    root: dom.window.document.getElementById("stocktake-orders") as HTMLElement,
    fetchMock,
    onBackToCount,
    onChanged,
  };
  open = h;
  return h;
}

function line(overrides: Record<string, unknown> = {}) {
  return {
    id: 21,
    item_id: 1,
    name: "Toilet Paper",
    count_unit: "box",
    image_id: null,
    price: 60,
    requested: 20,
    confirmed: 20,
    received: null,
    received_by: null,
    received_at: null,
    expected: 20,
    short: 0,
    finished: false,
    drop_reason: null,
    source_count_id: 7,
    shelf: 8,
    storage: 31,
    incoming: 0,
    par: 50,
    high_to_pct: 15,
    cover_pct: 0,
    effective_par: 58,
    adjustments: [],
    ...overrides,
  };
}

function detail(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    po_number: "PO-0005",
    supplier_id: 3,
    supplier_name: "Who Gives A Crap",
    status: "incoming",
    partly_received: false,
    line_count: 3,
    created_at: "2026-12-17T00:00:00.000Z",
    decided_at: "2026-12-17T01:00:00.000Z",
    reject_reason: null,
    count_id: 7,
    count_date: "2026-12-17",
    decided_by: { user_id: 3, username: "pat" },
    replaced_by: null,
    latest_request_id: null,
    read_only: false,
    lines: [
      line(),
      line({ id: 22, item_id: 2, name: "Tissue", requested: 12, confirmed: 12, expected: 12 }),
      line({ id: 23, item_id: 3, name: "Paper Towel", requested: 8, confirmed: 8, expected: 8 }),
    ],
    timeline: [],
    ...overrides,
  };
}

function receivedDetail(overrides: Record<string, unknown> = {}) {
  return detail({
    partly_received: true,
    lines: [
      line({ received: 18, received_by: { user_id: 2, username: "sam" }, received_at: "2026-12-18T00:00:00.000Z", short: 2, finished: true }),
      line({ id: 22, item_id: 2, name: "Tissue", requested: 12, confirmed: 12, expected: 12, received: 12, short: 0, finished: true }),
      line({ id: 23, item_id: 3, name: "Paper Towel", requested: 8, confirmed: 8, expected: 8, received: 5, short: 3, finished: true }),
    ],
    ...overrides,
  });
}

function controller(h: Harness, options: Record<string, unknown> = {}) {
  return h.receiving.create({
    root: h.root,
    document: h.dom.window.document,
    window: h.dom.window,
    role: "storekeeper",
    onBackToCount: h.onBackToCount,
    onChanged: h.onChanged,
    ...options,
  });
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("S9 receive delivery", () => {
  it("shows the PO number, supplier and an expected quantity per line", () => {
    const h = harness();
    const html = h.receiving.detailHtml(detail(), { role: "storekeeper" });
    expect(html).toContain("Receive delivery");
    expect(html).toContain("PO-0005");
    expect(html).toContain("Who Gives A Crap");
    expect(html).toContain("Expected 20");
    expect(html).toContain("Expected 12");
    expect(html).toContain("Expected 8");
    expect(html.match(/data-received=/g)).toHaveLength(3);
  });

  it("shows the item photo or placeholder on each line", () => {
    const h = harness();
    const html = h.receiving.detailHtml(
      detail({
        lines: [
          line({ image_id: 7 }),
          line({ id: 22, item_id: 2, name: "Tissue", image_id: null }),
        ],
      }),
      { role: "storekeeper" },
    );
    expect(html).toContain('src="/api/stocktake/images/7"');
    expect(html).toContain('aria-label="No photo"');
  });

  it("shows a finished line without an input", () => {
    const h = harness();
    const html = h.receiving.detailHtml(
      detail({ lines: [line({ finished: true, received: 20, short: 0 }), line({ id: 22, item_id: 2, name: "Tissue", expected: 12 })] }),
      { role: "storekeeper" },
    );
    expect(html).toContain("Finished");
    expect(html.match(/data-received=/g)).toHaveLength(1);
  });

  it("shows a Short preview as the quantity is typed", () => {
    const h = harness();
    const c = controller(h);
    c.render(detail());
    c.setReceived(21, "18");
    expect(h.root.textContent).toContain("Short 2");
    c.setReceived(21, "20");
    expect(h.root.textContent).not.toContain("Short 2");
  });

  it("sends only the lines with a value and leaves blank lines incoming", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/requests/11/receive") return jsonResponse(200, receivedDetail());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const c = controller(h);
    c.render(detail());
    c.setReceived(21, "18");
    await c.save();
    // A short line asks for confirmation first.
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.root.textContent).toContain("Confirm delivery");
    await c.save();

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests/11/receive",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ lines: [{ line_id: 21, received: 18 }] }),
      }),
    );
  });

  it("sends an explicit zero and finishes the line", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () =>
      jsonResponse(200, receivedDetail({ lines: [line({ received: 0, short: 20, finished: true })] })),
    );
    const c = controller(h);
    c.render(detail());
    c.setReceived(21, "0");
    await c.save();
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests/11/receive",
      expect.objectContaining({ body: JSON.stringify({ lines: [{ line_id: 21, received: 0 }] }) }),
    );
  });

  it("confirms short items before saving and keeps the entries on Back", async () => {
    const h = harness();
    const c = controller(h);
    c.render(detail());
    c.setReceived(21, "18");
    c.setReceived(22, "12");
    c.setReceived(23, "5");
    await c.save();

    expect(h.root.textContent).toContain("2 items arrived short. Check them before saving.");
    expect(h.root.textContent).toContain("Toilet Paper (box)");
    expect(h.root.textContent).toContain("Expected 20, received 18");
    expect(h.root.textContent).toContain("Short 2");
    expect(h.root.textContent).toContain("Paper Towel (box)");
    expect(h.root.textContent).toContain("Short 3");
    expect(h.root.textContent).toContain("Tissue arrived in full.");

    c.back();
    expect(h.root.textContent).toContain("Receive delivery");
    expect((h.root.querySelector("#st-received-21") as HTMLInputElement).value).toBe("18");
  });

  it("accepts overdelivery without a Short confirmation", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () =>
      jsonResponse(200, receivedDetail({ lines: [line({ received: 22, short: 0, finished: true })] })),
    );
    const c = controller(h);
    c.render(detail());
    c.setReceived(21, "22");
    await c.save();
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests/11/receive",
      expect.objectContaining({ body: JSON.stringify({ lines: [{ line_id: 21, received: 22 }] }) }),
    );
  });

  it("refuses an empty delivery and a non-whole quantity", async () => {
    const h = harness();
    const c = controller(h);
    c.render(detail());
    await c.save();
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.root.textContent).toContain("Enter at least one received quantity.");

    c.setReceived(21, "1.5");
    await c.save();
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.root.textContent).toContain("Enter a whole number of 0 or more.");
  });

  it("reloads a duplicate receipt and shows what was saved", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string, options: any) => {
      if (url === "/api/stocktake/requests/11/receive") {
        return jsonResponse(409, { error: "That line is already finished.", code: "line_finished", line_ids: [21] });
      }
      if (url === "/api/stocktake/requests/11" && (!options || options.method === "GET")) {
        return jsonResponse(200, receivedDetail());
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const c = controller(h);
    c.render(detail());
    c.setReceived(21, "18");
    await c.save();
    await c.save();
    expect(c.state.detail.lines[0].received).toBe(18);
    expect(h.root.textContent).toContain("That line is already finished.");
  });

  it("keeps the entries after a lost response and retries", async () => {
    const h = harness();
    let attempts = 0;
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/requests/11/receive") {
        attempts += 1;
        if (attempts === 1) throw new TypeError("Failed to fetch");
        return jsonResponse(200, receivedDetail());
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const c = controller(h);
    c.render(detail());
    c.setReceived(21, "18");
    await c.save();
    await c.save();
    expect(h.root.textContent).toContain("Not saved. Try again.");
    expect((h.root.querySelector("#st-received-21") as HTMLInputElement).value).toBe("18");

    await c.save();
    expect(attempts).toBe(2);
    expect(h.root.textContent).toContain("Delivery saved");
  });

  it("shows the saved summary and the return-to-count recheck message", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () => jsonResponse(200, receivedDetail()));
    const c = controller(h);
    c.render(detail());
    c.setReceived(21, "18");
    c.setReceived(22, "12");
    c.setReceived(23, "5");
    await c.save();
    await c.save();

    expect(h.root.textContent).toContain("Delivery saved");
    expect(h.root.textContent).toContain("PO-0005 from Who Gives A Crap is updated.");
    expect(h.root.textContent).toContain("2 items are recorded as Short: Toilet Paper (box) and Paper Towel (box).");
    expect(h.root.textContent).toContain("If a count is open, check these items again before submitting it.");

    (h.root.querySelector('[data-action="back-to-count"]') as HTMLButtonElement).click();
    expect(h.onBackToCount).toHaveBeenCalled();
  });

  it("escapes hostile item names", () => {
    const h = harness();
    const html = h.receiving.detailHtml(
      detail({ supplier_name: '<img src=x onerror="alert(1)">', lines: [line({ name: "<script>alert(1)</script>" })] }),
      { role: "storekeeper" },
    );
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>alert(1)</script>");
  });
});

describe("orders page integration", () => {
  it("uses the receiving view for a Storekeeper and the Purchasing view for Purchasing", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/stocktake/requests?")) {
        return jsonResponse(200, { requests: [], counts: { pending: 0, incoming: 0 }, next_before: null });
      }
      if (url === "/api/stocktake/requests/11") return jsonResponse(200, detail());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });

    const storekeeper = h.orders.mount({ root: h.root, document: h.dom.window.document, role: "storekeeper" });
    await storekeeper.openRequest(11);
    expect(h.root.textContent).toContain("Receive delivery");
    expect(h.root.querySelector('[data-action="save-delivery"]')).not.toBeNull();

    const purchasing = h.orders.mount({ root: h.root, document: h.dom.window.document, role: "purchasing" });
    await purchasing.openRequest(11);
    expect(h.root.textContent).toContain("Adjust quantity");
    expect(h.root.querySelector('[data-action="save-delivery"]')).toBeNull();
  });
});
