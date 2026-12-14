import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = [
  "api.js",
  "components.js",
  "images.js",
  "count-photos.js",
  "count-review.js",
  "count-result.js",
  "count.js",
].map((name) => readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"));

interface Harness {
  dom: JSDOM;
  count: any;
  photos: any;
  review: any;
  result: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
}

let open: Harness | null = null;

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function harness(): Harness {
  const dom = new JSDOM(
    '<!doctype html><html><body><main id="stocktake-count" class="st-page"></main></body></html>',
    { url: "http://localhost/stocktake-count.html", runScripts: "outside-only" },
  );
  for (const source of SOURCES) dom.window.eval(source);
  const fetchMock = vi.fn(async () => jsonResponse(200, {}));
  (dom.window as any).fetch = fetchMock;
  const h = {
    dom,
    count: (dom.window as any).StocktakeCount,
    photos: (dom.window as any).StocktakeCountPhotos,
    review: (dom.window as any).StocktakeCountReview,
    result: (dom.window as any).StocktakeCountResult,
    root: dom.window.document.getElementById("stocktake-count") as HTMLElement,
    fetchMock,
  };
  open = h;
  return h;
}

function line(overrides: Record<string, unknown> = {}) {
  return {
    item_id: 1,
    name: "Biscuits",
    category: "Consumables",
    count_unit: "box",
    image_id: null,
    supplier_name: "Aussie Biscuits",
    due_reason: "scheduled",
    shelf: 5,
    storage: 10,
    confirmed: true,
    from_last_count: false,
    revision: 11,
    counted_by: { user_id: 2, username: "sam" },
    counted_at: "2026-12-17T00:00:00.000Z",
    on_hand: 15,
    incoming: 0,
    par: 16,
    high_to_pct: 15,
    cover_pct: 0,
    effective_par: 19,
    preview_order: 4,
    result: "order",
    no_par: false,
    ...overrides,
  };
}

function count(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    count_date: "2026-12-17",
    kind: "regular",
    status: "open",
    started_by: { user_id: 2, username: "sam" },
    started_at: "2026-12-17T00:00:00.000Z",
    submitted_by: null,
    submitted_at: null,
    high_to_on: true,
    lines: [
      line(),
      line({ item_id: 2, name: "Milk", category: "Consumables", count_unit: "carton", supplier_name: "Costco", shelf: 34, storage: 50, on_hand: 84, par: 92, effective_par: 92, preview_order: 8, result: "order" }),
      line({ item_id: 3, name: "Wipes", category: "Cleaning", supplier_name: "Woolworths", shelf: 40, storage: 50, on_hand: 90, par: 90, effective_par: 90, preview_order: 0, result: "ok" }),
      line({ item_id: 4, name: "Handwash Tablet", category: "Cleaning", supplier_name: null, shelf: 1, storage: 1, on_hand: 2, par: 5, effective_par: 5, preview_order: 3, result: "no_supplier" }),
    ],
    photos: [],
    ...overrides,
  };
}

function today(overrides: Record<string, unknown> = {}) {
  return {
    date: "2026-12-17",
    is_order_day: true,
    next_order_day: "2026-12-17",
    due_count: 4,
    next_kind: "regular",
    open_count: null,
    high_to: { on: true, since: "2026-12-01T00:00:00.000Z" },
    undelivered: [],
    addable_items: [],
    ...overrides,
  };
}

function photo(area: string, overrides: Record<string, unknown> = {}) {
  return { image_id: 50, area, taken_at: "2026-12-17T00:00:00.000Z", expired: false, ...overrides };
}

function submitResult(overrides: Record<string, unknown> = {}) {
  return {
    count_id: 7,
    count_date: "2026-12-17",
    submitted_at: "2026-12-17T01:00:00.000Z",
    requests: [
      {
        request_id: 11,
        po_number: "PO-0007",
        supplier_id: 3,
        supplier_name: "Capital Linen",
        lines: [
          { item_id: 1, name: "Bath Towel", count_unit: "bundle", requested: 3 },
          { item_id: 2, name: "Pillowcases", count_unit: "bundle", requested: 2 },
        ],
      },
      {
        request_id: 12,
        po_number: null,
        supplier_id: null,
        supplier_name: null,
        lines: [{ item_id: 4, name: "Handwash Tablet", count_unit: "pack", requested: 3 }],
      },
    ],
    waiting: [
      { item_id: 5, name: "Pillow", count_unit: "each", shortage: 6, supplier_name: "ALS", next_order_day: "2026-12-18" },
    ],
    ...overrides,
  };
}

function mount(h: Harness, options: Record<string, unknown> = {}) {
  return h.count.mount({ root: h.root, document: h.dom.window.document, ...options });
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("S3 count photos", () => {
  it("names all nine areas and shows how many are done", () => {
    const h = harness();
    const html = h.photos.photosHtml(count({ photos: [photo("right_shelf"), photo("middle_shelf")] }), { uploads: {} });
    expect(html).toContain("Count photos");
    expect(html).toContain("2 of 9 photos");
    expect(html).toContain("Photos are kept for 90 days.");
    for (const label of ["Right shelf", "Middle shelf", "Left shelf", "Back shelf 1", "Back shelf 2", "Storage right", "Storage left", "Storage back", "Unpacked"]) {
      expect(html).toContain(label);
    }
  });

  it("shows uploading, failed and retry states", () => {
    const h = harness();
    const html = h.photos.photosHtml(count(), { uploads: { back_shelf_1: "uploading", storage_back: "failed" } });
    expect(html).toContain("Uploading");
    expect(html).toContain("Upload failed");
    expect(html).toContain('data-action="retry-photo"');
    expect(html).toContain('data-area="storage_back"');
  });

  it("offers replace and remove for an uploaded photo", () => {
    const h = harness();
    const html = h.photos.photosHtml(count({ photos: [photo("right_shelf")] }), { uploads: {} });
    expect(html).toContain("/api/stocktake/images/50");
    expect(html).toContain("Done");
    expect(html).toContain('data-action="take-photo"');
    expect(html).toContain('data-action="remove-photo"');
  });

  it("explains that a correction needs no new photos", () => {
    const h = harness();
    const html = h.photos.photosHtml(count({ kind: "correction" }), { uploads: {} });
    expect(html).toContain("does not need new photos");
  });

  it("uploads a JPEG and revokes the photo it replaces", async () => {
    const h = harness();
    const old = photo("right_shelf", { image_id: 50 });
    const fresh = photo("right_shelf", { image_id: 51 });
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count({ photos: [old] }) }));
      if (url === "/api/stocktake/counts/7/photos?area=right_shelf" && init.method === "POST") {
        return jsonResponse(201, { photos: [fresh] });
      }
      if (url === "/api/stocktake/counts/7/photos/50" && init.method === "DELETE") {
        return jsonResponse(200, { photos: [fresh] });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h, {
      images: { toJpeg: async () => new h.dom.window.Blob(["jpeg"], { type: "image/jpeg" }) },
    });
    await controller.load();

    await controller.uploadPhoto("right_shelf", new h.dom.window.Blob(["raw"], { type: "image/jpeg" }));

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/counts/7/photos?area=right_shelf",
      expect.objectContaining({ method: "POST", headers: expect.objectContaining({ "content-type": "image/jpeg" }) }),
    );
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/counts/7/photos/50",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(controller.state.count.photos).toEqual([fresh]);
  });
});

describe("S4 review", () => {
  it("names the missing items and photo areas", () => {
    const h = harness();
    const data = count({
      lines: [line({ confirmed: false }), line({ item_id: 2, name: "Milk", confirmed: true })],
      photos: [photo("right_shelf")],
    });
    const readiness = h.review.readiness(data);
    expect(readiness.ready).toBe(false);
    expect(readiness.missingItems.map((item: any) => item.name)).toEqual(["Biscuits"]);
    expect(readiness.missingAreas).toContain("middle_shelf");

    const html = h.review.reviewHtml(data, today(), { missing: readiness });
    expect(html).toContain("Not ready to submit");
    expect(html).toContain("Biscuits");
    expect(html).toContain("Middle shelf");
    expect(html).toContain('data-action="edit-item"');
    expect(html).toContain('data-action="photos"');
  });

  it("treats an expired photo as missing", () => {
    const h = harness();
    const data = count({ photos: [photo("right_shelf", { image_id: null, expired: true })] });
    const readiness = h.review.readiness(data);
    expect(readiness.missingAreas).toContain("right_shelf");
  });

  it("skips the photo requirement for a correction", () => {
    const h = harness();
    const readiness = h.review.readiness(count({ kind: "correction", photos: [] }));
    expect(readiness.missingAreas).toEqual([]);
    expect(readiness.correction).toBe(true);
  });

  it("shows every quantity and exactly three result labels", () => {
    const h = harness();
    const html = h.review.reviewHtml(count(), today(), {});
    for (const heading of ["Shelf", "Storage", "On hand", "Incoming", "PAR", "Result"]) {
      expect(html).toContain(heading);
    }
    expect(html).toContain(">5<");
    expect(html).toContain(">10<");
    expect(html).toContain(">15<");
    expect(html).toContain(">19<");
    expect(html).toContain("OK");
    expect(html).toContain("Order 4");
    expect(html).toContain("No supplier");
    expect(html).not.toContain("Short");
  });

  it("adds a No PAR note without a fourth result", () => {
    const h = harness();
    const data = count({ lines: [line({ par: null, effective_par: null, preview_order: null, no_par: true, result: "ok" })] });
    expect(h.review.resultLabel(data.lines[0])).toBe("OK");
    expect(h.review.reviewHtml(data, today(), {})).toContain("No PAR");
  });

  it("blocks submission while the count is not ready", () => {
    const h = harness();
    const data = count({ lines: [line({ confirmed: false })] });
    const html = h.review.reviewHtml(data, today(), { missing: h.review.readiness(data) });
    expect(html).toContain('data-action="submit"');
    expect(html).toContain("disabled");
  });

  it("edits a row and returns to review", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();

    controller.openReview();
    expect(controller.state.view).toBe("photos");
    controller.openReview();
    expect(controller.state.view).toBe("review");

    controller.editItem(2);
    expect(controller.state.view).toBe("count");
    expect(controller.state.currentItemId).toBe(2);

    controller.openReview();
    expect(controller.state.view).toBe("review");
  });
});

describe("S5 count result", () => {
  it("groups requests by supplier with PO numbers", () => {
    const h = harness();
    const html = h.result.resultHtml(submitResult(), count(), today());
    expect(html).toContain("Count result");
    expect(html).toContain("Capital Linen");
    expect(html).toContain("PO-0007");
    expect(html).toContain("Order 3");
    expect(html).toContain("Request created");
    expect(html).toContain("No supplier");
    expect(html).toContain("Needs a supplier");
    expect(html).toContain("Waiting for the Admin to assign a supplier.");
  });

  it("lists waiting shortages with the next order day", () => {
    const h = harness();
    const html = h.result.resultHtml(submitResult(), count(), today());
    expect(html).toContain("Waiting for the next order day");
    expect(html).toContain("Pillow");
    expect(html).toContain("Friday 18 December");
  });

  it("shows a result with no shortages", () => {
    const h = harness();
    const html = h.result.resultHtml(submitResult({ requests: [], waiting: [] }), count(), today());
    expect(html).toContain("No requests were created");
  });
});

describe("submission", () => {
  it("submits once and shows the result", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (url === "/api/stocktake/counts/7/submit" && init.method === "POST") return jsonResponse(200, submitResult());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();

    await controller.submit();

    expect(controller.state.view).toBe("result");
    expect(h.root.textContent).toContain("Count result");
    expect(h.root.textContent).toContain("PO-0007");
  });

  it("retries a lost submission without duplicating it", async () => {
    const h = harness();
    let attempts = 0;
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (url === "/api/stocktake/counts/7/submit" && init.method === "POST") {
        attempts += 1;
        if (attempts === 1) throw new Error("network down");
        return jsonResponse(200, submitResult());
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();

    await controller.submit();
    expect(controller.state.view).toBe("review");
    expect(h.dom.window.sessionStorage.getItem("staycrew.stocktake.pending-submit")).toBe("7");

    await controller.submit();
    expect(attempts).toBe(2);
    expect(controller.state.view).toBe("result");
    expect(h.dom.window.sessionStorage.getItem("staycrew.stocktake.pending-submit")).toBeNull();
  });

  it("recovers a lost submission after a reload", async () => {
    const h = harness();
    h.dom.window.sessionStorage.setItem("staycrew.stocktake.pending-submit", "7");
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today());
      if (url === "/api/stocktake/counts/7/submit" && init.method === "POST") return jsonResponse(200, submitResult());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);

    await controller.load();

    expect(controller.state.view).toBe("result");
    expect(h.root.textContent).toContain("Count result");
  });
});
