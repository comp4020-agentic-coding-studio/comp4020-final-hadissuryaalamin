import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "request-view.js", "purchasing.js", "orders.js"].map((name) =>
  readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  purchasing: any;
  orders: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
  onOpenRequest: ReturnType<typeof vi.fn>;
  onBack: ReturnType<typeof vi.fn>;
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
  const onOpenRequest = vi.fn();
  const onBack = vi.fn();
  const onChanged = vi.fn();
  const h = {
    dom,
    purchasing: (dom.window as any).StocktakePurchasing,
    orders: (dom.window as any).StocktakeOrders,
    root: dom.window.document.getElementById("stocktake-orders") as HTMLElement,
    fetchMock,
    onOpenRequest,
    onBack,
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
    requested: 19,
    confirmed: null,
    received: null,
    received_by: null,
    received_at: null,
    expected: 19,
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
    po_number: "PO-0008",
    supplier_id: 3,
    supplier_name: "Who Gives A Crap",
    status: "pending",
    partly_received: false,
    line_count: 3,
    created_at: "2026-12-17T00:00:00.000Z",
    decided_at: null,
    reject_reason: null,
    count_id: 7,
    count_date: "2026-12-17",
    decided_by: null,
    replaced_by: null,
    latest_request_id: null,
    read_only: false,
    lines: [
      line(),
      line({ id: 22, item_id: 2, name: "Tissue", requested: 15, expected: 15, price: 26, shelf: 7, storage: 24, par: 40, effective_par: 46 }),
      line({ id: 23, item_id: 3, name: "Paper Towel", requested: 7, expected: 7, price: 20, shelf: 4, storage: 6, par: 14, effective_par: 17 }),
    ],
    timeline: [],
    ...overrides,
  };
}

function incoming(overrides: Record<string, unknown> = {}) {
  return detail({
    status: "incoming",
    decided_at: "2026-12-17T01:00:00.000Z",
    decided_by: { user_id: 3, username: "pat" },
    lines: [
      line({
        confirmed: 15,
        expected: 15,
        adjustments: [
          { at: "2026-12-17T02:00:00.000Z", by: { user_id: 3, username: "pat" }, from: 19, to: 15, reason: "Supplier out of stock", image_id: 90 },
        ],
      }),
      line({ id: 22, item_id: 2, name: "Tissue", requested: 15, confirmed: 15, expected: 15, price: 26 }),
      line({ id: 23, item_id: 3, name: "Paper Towel", requested: 7, confirmed: 7, expected: 7, price: 20 }),
    ],
    ...overrides,
  });
}

function controller(h: Harness, options: Record<string, unknown> = {}) {
  return h.purchasing.create({
    root: h.root,
    document: h.dom.window.document,
    window: h.dom.window,
    role: "purchasing",
    onOpenRequest: h.onOpenRequest,
    onBack: h.onBack,
    onChanged: h.onChanged,
    ...options,
  });
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("S7 pending request", () => {
  it("shows the PO number, supplier, date, item count and status", () => {
    const h = harness();
    const html = h.purchasing.detailHtml(detail(), { role: "purchasing" });
    expect(html).toContain("PO-0008");
    expect(html).toContain("Who Gives A Crap");
    expect(html).toContain("Thu 17 Dec");
    expect(html).toContain("3 items");
    expect(html).toContain("Pending");
  });

  it("shows stock, incoming, order quantity, PAR breakdown and price", () => {
    const h = harness();
    const html = h.purchasing.detailHtml(detail(), { role: "purchasing" });
    expect(html).toContain("Stock");
    expect(html).toContain("39");
    expect(html).toContain("Shelf 8 + storage 31");
    expect(html).toContain("Incoming");
    expect(html).toContain("Order");
    expect(html).toContain("PAR 50 + High TO 15% = 58");
    expect(html).toContain("$60.00 per box");
  });

  it("labels High TO and weekend cover with the applied percentage", () => {
    const h = harness();
    const html = h.purchasing.detailHtml(
      detail({ lines: [line({ high_to_pct: 15, cover_pct: 10, effective_par: 63 })] }),
      { role: "purchasing" },
    );
    expect(html).toContain("High TO +15%");
    expect(html).toContain("Weekend cover +10%");
    expect(html).toContain("PAR 50 + High TO 15% + Weekend cover 10% = 63");
  });

  it("shows only the weekend cover label when High TO is off", () => {
    const h = harness();
    const html = h.purchasing.detailHtml(
      detail({ lines: [line({ high_to_pct: 0, cover_pct: 10, effective_par: 55 })] }),
      { role: "purchasing" },
    );
    expect(html).toContain("Weekend cover +10%");
    expect(html).not.toContain("High TO +");
  });

  it("marks an item without a price", () => {
    const h = harness();
    const html = h.purchasing.detailHtml(detail({ lines: [line({ price: null })] }), { role: "purchasing" });
    expect(html).toContain("No price");
  });

  it("offers a Drop control for every line", () => {
    const h = harness();
    const html = h.purchasing.detailHtml(detail(), { role: "purchasing" });
    expect(html.match(/data-action="open-drop"/g)).toHaveLength(3);
  });

  it("keeps Drop off until a reason is typed", () => {
    const h = harness();
    const c = controller(h);
    c.render(detail());
    c.openDrop(22);
    expect(h.root.textContent).toContain("Reason for dropping (required)");
    expect(h.root.textContent).toContain("Drop stays off until you type a reason.");

    c.confirmDrop(22);
    expect(c.state.drops[22]).toBeUndefined();
    expect(h.root.textContent).toContain("Type a reason before dropping this item.");

    c.setDropReason(22, "Supplier no longer stocks this size.");
    c.confirmDrop(22);
    expect(c.state.drops[22]).toBe("Supplier no longer stocks this size.");
    expect(h.root.textContent).toContain("Dropped");
    expect(h.root.textContent).toContain("Restore item");
  });

  it("restores a dropped line", () => {
    const h = harness();
    const c = controller(h);
    c.render(detail());
    c.openDrop(22);
    c.setDropReason(22, "Out of stock");
    c.confirmDrop(22);
    c.restoreLine(22);
    expect(c.state.drops[22]).toBeUndefined();
    expect(h.root.textContent).not.toContain("Restore item");
  });

  it("approves with the dropped lines and their reasons", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/requests/11/approve") return jsonResponse(200, incoming());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const c = controller(h);
    c.render(detail());
    c.openDrop(23);
    c.setDropReason(23, "Supplier no longer stocks this size.");
    c.confirmDrop(23);

    await c.approve();

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests/11/approve",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ drops: [{ line_id: 23, reason: "Supplier no longer stocks this size." }] }),
      }),
    );
    expect(c.state.detail.status).toBe("incoming");
    expect(h.root.textContent).toContain("Order approved");
    expect(h.root.textContent).toContain("Place it with the supplier outside StayCrew.");
    expect(h.onChanged).toHaveBeenCalled();
  });

  it("prevents approving when every line is dropped", async () => {
    const h = harness();
    const c = controller(h);
    c.render(detail());
    for (const id of [21, 22, 23]) {
      c.openDrop(id);
      c.setDropReason(id, "Not needed");
      c.confirmDrop(id);
    }
    expect(h.root.querySelector('[data-action="approve"]')?.hasAttribute("disabled")).toBe(true);

    await c.approve();
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.root.textContent).toContain("Keep at least one item, or reject the request.");
  });

  it("shows a replaced request with a link to the latest one", () => {
    const h = harness();
    const c = controller(h);
    c.render(detail({ status: "replaced", latest_request_id: 12 }));
    expect(h.root.textContent).toContain("A newer count replaced this request.");
    expect(h.root.querySelector('[data-action="approve"]')?.hasAttribute("disabled")).toBe(true);

    (h.root.querySelector('[data-action="open-latest"]') as HTMLButtonElement).click();
    expect(h.onOpenRequest).toHaveBeenCalledWith(12);
  });

  it("returns to Orders when a replaced request has no newer request", () => {
    const h = harness();
    const c = controller(h);
    c.render(detail({ status: "replaced", latest_request_id: null }));
    expect(h.root.textContent).toContain("No newer request is pending.");
    (h.root.querySelector('[data-action="back-to-orders"]') as HTMLButtonElement).click();
    expect(h.onBack).toHaveBeenCalled();
  });

  it("turns a request_replaced failure into the replaced state", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () =>
      jsonResponse(409, { error: "A newer count replaced this request.", code: "request_replaced", latest_request_id: 12 }),
    );
    const c = controller(h);
    c.render(detail());
    await c.approve();
    expect(c.state.detail.status).toBe("replaced");
    expect(c.state.detail.latest_request_id).toBe(12);
    expect(h.root.textContent).toContain("Open latest request");
  });

  it("shows an already decided request without actions", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () =>
      jsonResponse(409, {
        error: "Someone already decided this request.",
        code: "already_decided",
        status: "incoming",
        decided_by: { user_id: 3, username: "pat" },
      }),
    );
    const c = controller(h);
    c.render(detail());
    await c.approve();
    expect(c.state.detail.status).toBe("incoming");
    expect(h.root.textContent).toContain("Someone already decided this request.");
    expect(h.root.textContent).toContain("pat");
    expect(h.root.querySelector('[data-action="approve"]')).toBeNull();
  });

  it("keeps the No supplier list read-only", () => {
    const h = harness();
    const c = controller(h);
    c.render(detail({ po_number: null, supplier_id: null, supplier_name: null, read_only: true }));
    expect(h.root.textContent).toContain("No supplier");
    expect(h.root.textContent).toContain("Approval unavailable until the Admin assigns a supplier.");
    expect(h.root.querySelector('[data-action="approve"]')).toBeNull();
    expect(h.root.querySelector('[data-action="open-drop"]')).toBeNull();
    expect(h.root.querySelector('[data-action="open-reject"]')).toBeNull();
  });

  it("rejects with a required reason", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/requests/11/reject") {
        return jsonResponse(200, detail({ status: "rejected", reject_reason: "Ordered by mistake", decided_by: { user_id: 3, username: "pat" } }));
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const c = controller(h);
    c.render(detail());
    c.openReject();
    c.confirmReject();
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.root.textContent).toContain("Type a reason before rejecting this request.");

    c.setRejectReason("Ordered by mistake");
    await c.confirmReject();
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests/11/reject",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ reason: "Ordered by mistake" }) }),
    );
    expect(c.state.detail.status).toBe("rejected");
  });

  it("keeps the reject reason after a recoverable failure", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () =>
      jsonResponse(500, { error: "Something went wrong.", code: "request_failed" }),
    );
    const c = controller(h);
    c.render(detail());
    c.openReject();
    c.setRejectReason("Ordered by mistake");
    await c.confirmReject();
    expect(c.state.rejectReason).toBe("Ordered by mistake");
    expect((h.root.querySelector("#st-reject-reason") as HTMLTextAreaElement).value).toBe("Ordered by mistake");
    expect(h.root.textContent).toContain("Something went wrong.");
  });

  it("escapes hostile supplier and item names", () => {
    const h = harness();
    const html = h.purchasing.detailHtml(
      detail({ supplier_name: '<img src=x onerror="alert(1)">', lines: [line({ name: "<script>alert(1)</script>" })] }),
      { role: "purchasing" },
    );
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>alert(1)</script>");
  });
});

describe("S8 incoming request", () => {
  it("shows requested and confirmed quantities with reasons and evidence", () => {
    const h = harness();
    const html = h.purchasing.detailHtml(incoming(), { role: "purchasing" });
    expect(html).toContain("Requested");
    expect(html).toContain("Confirmed");
    expect(html).toContain("19");
    expect(html).toContain("15");
    expect(html).toContain("Supplier out of stock");
    expect(html).toContain("/api/stocktake/images/90");
    expect(html).toContain("Adjust quantity");
  });

  it("does not offer Adjust on a finished line", () => {
    const h = harness();
    const html = h.purchasing.detailHtml(
      incoming({ lines: [line({ confirmed: 0, expected: 0, finished: true })] }),
      { role: "purchasing" },
    );
    expect(html).toContain("Finished");
    expect(html).not.toContain("Adjust quantity");
  });

  it("refuses an increase before sending it", async () => {
    const h = harness();
    const c = controller(h);
    c.render(incoming());
    c.openAdjust(21);
    c.setAdjustQuantity("20");
    c.setAdjustReason("Supplier can send more");
    await c.saveAdjust(21);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.root.textContent).toContain("The new quantity must be below 15.");
  });

  it("requires a reason for a reduction", async () => {
    const h = harness();
    const c = controller(h);
    c.render(incoming());
    c.openAdjust(21);
    c.setAdjustQuantity("8");
    await c.saveAdjust(21);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.root.textContent).toContain("Type a reason for the reduction.");
  });

  it("saves a reduction with its reason and evidence", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/requests/11/lines/21/confirmed") {
        return jsonResponse(200, incoming({ lines: [line({ confirmed: 8, expected: 8, adjustments: [] })] }));
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const c = controller(h);
    c.render(incoming());
    c.openAdjust(21);
    c.setAdjustQuantity("8");
    c.setAdjustReason("Supplier out of stock");
    c.state.evidence[21] = 90;
    await c.saveAdjust(21);

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests/11/lines/21/confirmed",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ quantity: 8, reason: "Supplier out of stock", evidence_image_id: 90 }),
      }),
    );
    expect(c.state.detail.lines[0].confirmed).toBe(8);
    expect(h.root.textContent).toContain("Quantity updated");
  });

  it("accepts zero to close a line", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () =>
      jsonResponse(200, incoming({ lines: [line({ confirmed: 0, expected: 0, finished: true })] })),
    );
    const c = controller(h);
    c.render(incoming());
    c.openAdjust(21);
    c.setAdjustQuantity("0");
    c.setAdjustReason("Nothing is coming");
    await c.saveAdjust(21);
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests/11/lines/21/confirmed",
      expect.objectContaining({ body: JSON.stringify({ quantity: 0, reason: "Nothing is coming" }) }),
    );
    expect(c.state.detail.lines[0].finished).toBe(true);
  });

  it("keeps the adjustment inputs after a recoverable failure", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () =>
      jsonResponse(500, { error: "Something went wrong.", code: "request_failed" }),
    );
    const c = controller(h);
    c.render(incoming());
    c.openAdjust(21);
    c.setAdjustQuantity("8");
    c.setAdjustReason("Supplier out of stock");
    await c.saveAdjust(21);
    expect(c.state.adjustQuantity).toBe("8");
    expect(c.state.adjustReason).toBe("Supplier out of stock");
    expect((h.root.querySelector("#st-adjust-quantity") as HTMLInputElement).value).toBe("8");
    expect(h.root.textContent).toContain("Something went wrong.");
  });

  it("asks for a new evidence photo when the old one cannot be used", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () =>
      jsonResponse(409, { error: "That photo is no longer available.", code: "image_unavailable" }),
    );
    const c = controller(h);
    c.render(incoming());
    c.openAdjust(21);
    c.setAdjustQuantity("8");
    c.setAdjustReason("Supplier out of stock");
    c.state.evidence[21] = 90;
    await c.saveAdjust(21);
    expect(c.state.evidence[21]).toBeUndefined();
    expect(h.root.textContent).toContain("Upload the evidence photo again.");
  });

  it("uploads evidence as a raw JPEG body", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/requests/11/lines/21/evidence") return jsonResponse(201, { image_id: 90 });
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const c = controller(h);
    c.render(incoming());
    c.openAdjust(21);
    const file = new h.dom.window.File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], "evidence.jpg", { type: "image/jpeg" });
    await c.attachEvidence(21, file);
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/requests/11/lines/21/evidence",
      expect.objectContaining({ method: "POST", body: file }),
    );
    expect(c.state.evidence[21]).toBe(90);
    expect(h.root.textContent).toContain("Photo attached");
  });

  it("reloads a finished line and explains what was saved", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string, options: any) => {
      if (url === "/api/stocktake/requests/11/lines/21/confirmed") {
        return jsonResponse(409, { error: "That line is already finished.", code: "line_finished", line_ids: [21] });
      }
      if (url === "/api/stocktake/requests/11" && (!options || options.method === "GET")) {
        return jsonResponse(200, incoming({ lines: [line({ confirmed: 8, expected: 8, finished: true })] }));
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const c = controller(h);
    c.render(incoming());
    c.openAdjust(21);
    c.setAdjustQuantity("8");
    c.setAdjustReason("Supplier out of stock");
    await c.saveAdjust(21);
    expect(c.state.detail.lines[0].finished).toBe(true);
    expect(h.root.textContent).toContain("That line is already finished.");
  });
});

describe("orders page integration", () => {
  it("uses the Purchasing view for a pending request and the read-only view for a Storekeeper", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/stocktake/requests?")) {
        return jsonResponse(200, { requests: [], counts: { pending: 0, incoming: 0 }, next_before: null });
      }
      if (url === "/api/stocktake/requests/11") return jsonResponse(200, detail());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });

    const purchasing = h.orders.mount({ root: h.root, document: h.dom.window.document, role: "purchasing" });
    await purchasing.openRequest(11);
    expect(h.root.querySelector('[data-action="approve"]')).not.toBeNull();

    const storekeeper = h.orders.mount({ root: h.root, document: h.dom.window.document, role: "storekeeper" });
    await storekeeper.openRequest(11);
    expect(h.root.querySelector('[data-action="approve"]')).toBeNull();
    expect(h.root.textContent).toContain("Timeline");
  });

  it("renders item photo or No photo placeholder on S7 and S8 lines (FR-43)", () => {
    const h = harness();
    const c = controller(h);
    c.render(detail({
      lines: [
        line({ id: 21, name: "With Photo", image_id: 42 }),
        line({ id: 22, name: "Without Photo", image_id: null }),
      ],
    }));
    expect(h.root.innerHTML).toContain("/api/stocktake/images/42");
    expect(h.root.innerHTML).toContain('aria-label="No photo"');

    c.render(incoming({
      lines: [
        line({ id: 21, name: "With Photo", image_id: 42, confirmed: 10, expected: 10 }),
        line({ id: 22, name: "Without Photo", image_id: null, confirmed: 5, expected: 5 }),
      ],
    }));
    expect(h.root.innerHTML).toContain("/api/stocktake/images/42");
    expect(h.root.innerHTML).toContain('aria-label="No photo"');
  });
});
