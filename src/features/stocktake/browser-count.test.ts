import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "count.js"].map((name) =>
  readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  count: any;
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
    confirmed: false,
    from_last_count: true,
    revision: 11,
    counted_by: null,
    counted_at: null,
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
      line({ item_id: 2, name: "Milk", category: "Consumables", count_unit: "carton", shelf: null, storage: null, confirmed: false, from_last_count: false, revision: 12, on_hand: null, effective_par: 12, preview_order: null }),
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
    due_count: 62,
    next_kind: "regular",
    open_count: null,
    high_to: { on: true, since: "2026-12-01T00:00:00.000Z" },
    undelivered: [],
    addable_items: [],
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

describe("S1 count summary", () => {
  it("shows the date, due count, order day and a nonblocking incoming reminder", () => {
    const { count } = harness();
    const html = count.summaryHtml(
      today({
        undelivered: [
          { request_id: 3, po_number: "PO-0003", supplier_name: "Capital Linen" },
          { request_id: 4, po_number: "PO-0004", supplier_name: "Aussie Biscuits" },
        ],
      }),
    );

    expect(html).toContain("Thursday 17 December");
    expect(html).toContain("62 items");
    expect(html).toContain("Order day");
    expect(html).toContain("2 orders are still incoming");
    expect(html).toContain("Record anything that has arrived");
    expect(html).toContain('data-action="start"');
    expect(html).not.toContain("disabled");
  });

  it("offers resume for an open count and explains a correction", () => {
    const h = harness();
    const resume = h.count.summaryHtml(today({ open_count: count() }));
    expect(resume).toContain("Resume count");
    expect(resume).toContain("0 of 2 counted");

    const correction = h.count.summaryHtml(today({ next_kind: "correction", due_count: 0 }));
    expect(correction).toContain("Start correction");
    expect(correction).toContain("correction");
  });

  it("shows an empty state when nothing is due", () => {
    const { count } = harness();
    const html = count.summaryHtml(today({ due_count: 0, is_order_day: false }));
    expect(html).toContain("Nothing is due today");
    expect(html).not.toContain('data-action="start"');
  });
});

describe("S2 counting", () => {
  it("starts a count and shows counted progress", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today());
      if (url === "/api/stocktake/counts" && init.method === "POST") return jsonResponse(201, count());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);

    await controller.load();
    expect(h.root.textContent).toContain("Start count");

    await controller.start();
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/counts",
      expect.objectContaining({ method: "POST" }),
    );
    expect(h.root.textContent).toContain("0 of 2 counted");
    expect(h.root.textContent).toContain("Biscuits");
  });

  it("marks prefilled values as unconfirmed until edited or confirmed", () => {
    const { count } = harness();
    const html = count.itemCardHtml(line(), { highToOn: true });
    expect(html).toContain("From last count");
    expect(html).toContain("Confirm count");
    expect(html).toContain("Confirm or edit to count it");
    expect(html).toContain('data-field="shelf"');
    expect(html).toContain('data-field="storage"');
    expect(html).toContain('value="5"');
    expect(html).toContain('value="10"');
  });

  it("saves an explicit zero and counts the line", async () => {
    const h = harness();
    const saved = line({ shelf: 0, storage: 0, confirmed: true, from_last_count: false, revision: 13, on_hand: 0, preview_order: 19 });
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (url === "/api/stocktake/counts/7/lines/1" && init.method === "PUT") return jsonResponse(200, { line: saved });
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();

    await controller.saveLine(1, 0, 0);

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/counts/7/lines/1",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ shelf: 0, storage: 0, revision: 11 }),
      }),
    );
    expect(controller.state.count.lines[0].confirmed).toBe(true);
    expect(h.root.textContent).toContain("1 of 2 counted");
    expect(h.root.textContent).not.toContain("From last count");
  });

  it("keeps a blank quantity blank instead of treating it as zero", async () => {
    const h = harness();
    const saved = line({ shelf: null, storage: 10, confirmed: false, revision: 13, on_hand: null, preview_order: null });
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (url === "/api/stocktake/counts/7/lines/1" && init.method === "PUT") return jsonResponse(200, { line: saved });
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();

    await controller.saveLine(1, null, 10);

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/counts/7/lines/1",
      expect.objectContaining({ body: JSON.stringify({ shelf: null, storage: 10, revision: 11 }) }),
    );
    expect(controller.state.count.lines[0].confirmed).toBe(false);
    expect(h.root.textContent).toContain("0 of 2 counted");
  });

  it("steps quantities with the plus and minus controls", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (url === "/api/stocktake/counts/7/lines/1" && init.method === "PUT") {
        const body = JSON.parse(init.body);
        return jsonResponse(200, { line: line({ shelf: body.shelf, storage: body.storage, confirmed: true, revision: 20 }) });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();

    const plus = h.root.querySelector('[data-step="1"][data-field="shelf"]') as HTMLButtonElement;
    plus.click();
    await controller.settled();

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/counts/7/lines/1",
      expect.objectContaining({ body: JSON.stringify({ shelf: 6, storage: 10, revision: 11 }) }),
    );
    expect((h.root.querySelector('input[data-field="shelf"]') as HTMLInputElement).value).toBe("6");
  });

  it("confirms prefilled values with the current revision", async () => {
    const h = harness();
    const confirmed = line({ confirmed: true, from_last_count: false, revision: 14 });
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (url === "/api/stocktake/counts/7/lines/1/confirm" && init.method === "POST") return jsonResponse(200, { line: confirmed });
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();

    await controller.confirmLine(1);

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/counts/7/lines/1/confirm",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ revision: 11 }) }),
    );
    expect(controller.state.count.lines[0].confirmed).toBe(true);
    expect(h.root.textContent).toContain("1 of 2 counted");
  });

  it("shows the server preview, High TO and weekend cover labels", () => {
    const { count } = harness();
    const html = count.itemCardHtml(line({ cover_pct: 10, effective_par: 20, preview_order: 5 }), { highToOn: true });
    expect(html).toContain("Stock vs PAR");
    expect(html).toContain("On hand");
    expect(html).toContain("Effective PAR");
    expect(html).toContain("To order");
    expect(html).toContain("High TO +15%");
    expect(html).toContain("Weekend cover +10%");
    expect(html).toContain(">20<");
    expect(html).toContain(">5<");
  });

  it("shows a no-PAR note instead of an order quantity", () => {
    const { count } = harness();
    const html = count.itemCardHtml(line({ par: null, effective_par: null, preview_order: null, no_par: true }), { highToOn: true });
    expect(html).toContain("No PAR");
    expect(html).toContain("not ordered automatically");
  });

  it("navigates by category, search and the not-counted filter", () => {
    const h = harness();
    const data = count({
      lines: [
        line(),
        line({ item_id: 2, name: "Milk", category: "Consumables", confirmed: true, from_last_count: false, revision: 12 }),
        line({ item_id: 3, name: "Bleach", category: "Cleaning", confirmed: false, from_last_count: false, revision: 13 }),
      ],
    });

    const cleaning = h.count.visibleLines(data, { category: "Cleaning" });
    expect(cleaning.map((item: any) => item.name)).toEqual(["Bleach"]);

    const search = h.count.visibleLines(data, { query: "mil" });
    expect(search.map((item: any) => item.name)).toEqual(["Milk"]);

    const notCounted = h.count.visibleLines(data, { notCounted: true });
    expect(notCounted.map((item: any) => item.name)).toEqual(["Biscuits", "Bleach"]);

    const categories = h.count.categories(data);
    expect(categories.map((item: any) => item.name)).toEqual(["Consumables", "Cleaning"]);
    expect(categories[0]).toMatchObject({ counted: 1, total: 2 });
  });

  it("lists every item with a counted check and an on-hand chip", () => {
    const h = harness();
    const data = count({
      lines: [
        line({ confirmed: true, from_last_count: false }),
        line({ item_id: 2, name: "Milk", category: "Consumables", count_unit: "carton", shelf: null, storage: null, confirmed: false, from_last_count: false, revision: 12, on_hand: null, effective_par: 12, preview_order: null }),
      ],
    });
    const html = h.count.allItemsHtml(data, {});
    expect(html).toContain("All items");
    expect(html).toContain("Biscuits");
    expect(html).toContain("Milk");
    expect(html).toContain("Counted");
    expect(html).toContain("Not counted");
    expect(html).toContain("15 / 19");
    expect(html).toContain('data-action="select-item"');
  });

  it("adds an item that is not due and selects it", async () => {
    const h = harness();
    const added = line({ item_id: 9, name: "Paper towel", category: "Consumables", due_reason: "added", shelf: null, storage: null, confirmed: false, from_last_count: false, revision: 30, on_hand: null, preview_order: null });
    h.fetchMock.mockImplementation(async (url: string, init: any) => {
      if (url === "/api/stocktake/today") {
        return jsonResponse(200, today({
          open_count: count(),
          addable_items: [{ item_id: 9, name: "Paper towel", category: "Consumables", count_unit: "roll", image_id: null }],
        }));
      }
      if (url === "/api/stocktake/counts/7/lines" && init.method === "POST") return jsonResponse(201, { line: added });
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();

    expect(h.root.textContent).toContain("Add an item that is not due");
    await controller.addItem(9);

    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/counts/7/lines",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ item_id: 9 }) }),
    );
    expect(controller.state.count.lines.map((item: any) => item.item_id)).toContain(9);
    expect(controller.state.currentItemId).toBe(9);
  });

  it("moves to the next and previous item", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();

    expect(controller.state.currentItemId).toBe(1);
    controller.next();
    expect(controller.state.currentItemId).toBe(2);
    controller.previous();
    expect(controller.state.currentItemId).toBe(1);
  });

  it("escapes hostile item names", () => {
    const h = harness();
    const html = h.count.itemCardHtml(line({ name: '<img src=x onerror="alert(1)">' }), { highToOn: true });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&" + "lt;img src=x");
  });
});
