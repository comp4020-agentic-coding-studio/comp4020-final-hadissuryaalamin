import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "suppliers.js", "item-editor.js", "high-to.js", "catalogue.js"].map(
  (name) => readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  catalogue: any;
  editor: any;
  highTo: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
}

let open: Harness | null = null;

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function harness(): Harness {
  const dom = new JSDOM(
    '<!doctype html><html><body><main id="stocktake-catalogue" class="st-page"></main></body></html>',
    { url: "http://localhost/stocktake-catalogue.html", runScripts: "outside-only" },
  );
  for (const source of SOURCES) dom.window.eval(source);
  const fetchMock = vi.fn(async () => jsonResponse(200, {}));
  (dom.window as any).fetch = fetchMock;
  const h = {
    dom,
    catalogue: (dom.window as any).StocktakeCatalogue,
    editor: (dom.window as any).StocktakeItemEditor,
    highTo: (dom.window as any).StocktakeHighTo,
    root: dom.window.document.getElementById("stocktake-catalogue") as HTMLElement,
    fetchMock,
  };
  open = h;
  return h;
}

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: "Toilet Paper",
    category_id: 1,
    count_unit: "box",
    par: 50,
    supplier_id: 1,
    purchase_price: 60,
    supplier_reference: "TP-50",
    notes: null,
    count_frequency: "twice_weekly",
    high_to_pct: 15,
    active: true,
    image_id: null,
    ...overrides,
  };
}

function catalogue(overrides: Record<string, unknown> = {}) {
  return {
    items: [
      item(),
      item({ id: 2, name: "Bath Towel", category_id: 2, count_unit: "bundle", par: 145, supplier_id: 2, purchase_price: null, count_frequency: "daily", high_to_pct: 0 }),
      item({ id: 3, name: "Pump - Handwash (Foam)", count_unit: "piece", par: null, supplier_id: null, purchase_price: null, count_frequency: "monthly", high_to_pct: 0 }),
    ],
    suppliers: [
      { id: 1, code: "WHO-GIVES-A-CRAP", name: "Who Gives A Crap", email: null, phone: null, website_url: null, order_days: [1, 4], cover_day: null, cover_pct: 0, active: true },
      { id: 2, code: "CAPITAL-LINEN", name: "Capital Linen", email: null, phone: null, website_url: null, order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 10, active: true },
    ],
    categories: [
      { id: 1, name: "Consumables" },
      { id: 2, name: "Linen stock" },
    ],
    high_to: { on: true, since: "2026-12-15T00:00:00.000Z" },
    missing: { par: 1, supplier: 1, price: 2 },
    ...overrides,
  };
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("S13 High TO", () => {
  it("shows the switch on with the date it was switched on", () => {
    const h = harness();
    const html = h.highTo.switchHtml({ on: true, since: "2026-12-15T00:00:00.000Z" });
    expect(html).toContain("High TO");
    expect(html).toContain("On since 15 Dec");
    expect(html).toContain("checked");
    expect(html).toContain("High TO on");
  });

  it("shows the switch off without an activation date", () => {
    const h = harness();
    const html = h.highTo.switchHtml({ on: false, since: null });
    expect(html).toContain("Off");
    expect(html).not.toContain("On since");
    expect(html).not.toContain("checked");
    expect(html).toContain("High TO off");
  });

  it("raises PAR with exact integer arithmetic", () => {
    const h = harness();
    expect(h.highTo.raisedPar(50, 15)).toBe(58);
    expect(h.highTo.raisedPar(14, 15)).toBe(17);
    expect(h.highTo.raisedPar(145, 0)).toBe(145);
    expect(h.highTo.raisedPar(1, 1)).toBe(2);
    expect(h.highTo.raisedPar(null, 15)).toBeNull();
  });

  it("lists each item with its saved PAR, percentage and raised PAR", () => {
    const h = harness();
    const html = h.highTo.listHtml(catalogue(), { highToOn: true });
    expect(html).toContain("Toilet Paper");
    expect(html).toContain("Consumables");
    expect(html).toContain("50 to 58");
    expect(html).toContain('value="15"');
    expect(html).toContain("0% leaves the item unchanged.");
  });

  it("keeps the saved PAR and configured percentage when High TO is off", () => {
    const h = harness();
    const html = h.highTo.listHtml(catalogue(), { highToOn: false });
    expect(html).toContain("50 to 50");
    expect(html).toContain('value="15"');
  });

  it("filters by search and by 0% items", () => {
    const h = harness();
    const data = catalogue();
    expect(h.highTo.filterItems(data.items, { query: "towel" })).toHaveLength(1);
    expect(h.highTo.filterItems(data.items, { zeroOnly: true })).toHaveLength(2);
    expect(h.highTo.filterItems(data.items, { query: "towel", zeroOnly: true })).toHaveLength(1);
  });

  it("escapes hostile item names", () => {
    const h = harness();
    const html = h.highTo.listHtml(catalogue({ items: [item({ name: '<img src=x onerror="alert(1)">' })] }), { highToOn: true });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&" + "lt;img src=x");
  });
});

describe("S14 item editor", () => {
  it("renders every approved item field", () => {
    const h = harness();
    const html = h.editor.formHtml(item(), {}, "", { categories: catalogue().categories, suppliers: catalogue().suppliers, highToOn: true });
    for (const label of ["Photo", "Name", "Category", "Count unit", "PAR", "Supplier", "Purchase price", "Supplier reference", "Count frequency", "High TO increase", "Notes", "Active"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain("Twice weekly");
    expect(html).toContain("Daily");
    expect(html).toContain("Monthly");
  });

  it("keeps quotes inside the name attribute without injecting attributes", () => {
    const h = harness();
    const hostile = '14" Mop" autofocus onfocus="alert(1)';
    const root = h.dom.window.document.createElement("div");
    root.innerHTML = h.editor.formHtml(item({ name: hostile }), {}, "", {
      categories: catalogue().categories,
      suppliers: catalogue().suppliers,
      highToOn: true,
    });
    const nameInput = root.querySelector('input[name="name"]') as HTMLInputElement;
    expect(nameInput.value).toBe(hostile);
    expect(nameInput.hasAttribute("autofocus")).toBe(false);
    expect(nameInput.hasAttribute("onfocus")).toBe(false);
    expect(root.querySelectorAll("[onfocus]")).toHaveLength(0);
  });

  it("shows a placeholder without a photo and the image with one", () => {
    const h = harness();
    const options = { categories: catalogue().categories, suppliers: catalogue().suppliers, highToOn: true };
    const empty = h.editor.formHtml(item(), {}, "", options);
    expect(empty).toContain("No photo");
    expect(empty).not.toContain("Remove photo");
    const withPhoto = h.editor.formHtml(item({ image_id: 7 }), {}, "", options);
    expect(withPhoto).toContain("/api/stocktake/images/7");
    expect(withPhoto).toContain("Remove photo");
  });

  it("keeps the saved PAR distinct from the raised preview", () => {
    const h = harness();
    const html = h.editor.formHtml(item(), {}, "", { categories: catalogue().categories, suppliers: catalogue().suppliers, highToOn: true });
    expect(html).toContain('name="par"');
    expect(html).toContain('value="50"');
    expect(html).toContain("Raised to 58");
    expect(html).toContain("saved PAR stays 50");
  });

  it("reads blanks as null and numbers as numbers", () => {
    const h = harness();
    const root = h.dom.window.document.createElement("div");
    root.innerHTML = h.editor.formHtml(
      {
        name: "Toilet Paper",
        category_id: 1,
        count_unit: "box",
        par: null,
        supplier_id: null,
        purchase_price: null,
        supplier_reference: null,
        notes: null,
        count_frequency: "weekly",
        high_to_pct: 15,
        active: true,
      },
      {},
      "",
      { categories: catalogue().categories, suppliers: catalogue().suppliers, highToOn: true },
    );
    const input = h.editor.readForm(root);
    expect(input.par).toBeNull();
    expect(input.supplier_id).toBeNull();
    expect(input.purchase_price).toBeNull();
    expect(input.supplier_reference).toBeNull();
    expect(input.notes).toBeNull();
    expect(input.category_id).toBe(1);
    expect(input.high_to_pct).toBe(15);
    expect(input.active).toBe(true);
  });

  it("reads the Active switch from the rendered form", () => {
    const h = harness();
    const options = { categories: catalogue().categories, suppliers: catalogue().suppliers, highToOn: true };
    const read = (active: boolean) => {
      const root = h.dom.window.document.createElement("div");
      root.innerHTML = h.editor.formHtml(item({ active }), {}, "", options);
      return h.editor.readForm(root);
    };
    expect(read(true).active).toBe(true);
    expect(read(false).active).toBe(false);
  });

  it("refuses a fractional PAR with a field error", () => {
    const h = harness();
    const errors = h.editor.validateForm({ ...h.editor.toInput(item()), par: 50.5 });
    expect(errors.par).toContain("whole number");
  });

  it("refuses out-of-range values and missing required fields", () => {
    const h = harness();
    const base = h.editor.toInput(item());
    expect(h.editor.validateForm({ ...base, par: 100000 }).par).toContain("99,999");
    expect(h.editor.validateForm({ ...base, high_to_pct: 101 }).high_to_pct).toContain("0 to 100");
    expect(h.editor.validateForm({ ...base, high_to_pct: 12.5 }).high_to_pct).toContain("whole number");
    expect(h.editor.validateForm({ ...base, purchase_price: -1 }).purchase_price).toContain("0 or more");
    expect(h.editor.validateForm({ ...base, name: "  " }).name).toContain("name");
    expect(h.editor.validateForm({ ...base, count_unit: "" }).count_unit).toContain("unit");
  });

  it("accepts a complete valid item", () => {
    const h = harness();
    expect(h.editor.validateForm(h.editor.toInput(item()))).toEqual({});
    expect(h.editor.validateForm(h.editor.toInput(item({ par: null, purchase_price: null, supplier_id: null })))).toEqual({});
  });

  it("maps an item record to the item input and applies overrides", () => {
    const h = harness();
    const input = h.editor.toInput(item(), { high_to_pct: 0 });
    expect(input).toEqual({
      name: "Toilet Paper",
      category_id: 1,
      count_unit: "box",
      par: 50,
      supplier_id: 1,
      purchase_price: 60,
      supplier_reference: "TP-50",
      notes: null,
      count_frequency: "twice_weekly",
      high_to_pct: 0,
      active: true,
    });
  });

  it("uploads a resized item photo as a raw JPEG body", async () => {
    const h = harness();
    h.fetchMock.mockResolvedValueOnce(jsonResponse(201, { image_id: 9 }));
    const images = { toJpeg: vi.fn(async () => new Blob(["jpeg"], { type: "image/jpeg" })) };
    const result = await h.editor.uploadPhoto(h.dom.window.StocktakeApi, images, 7, new Blob(["raw"]));
    expect(images.toJpeg).toHaveBeenCalledWith(expect.anything(), "item");
    expect(result).toEqual({ image_id: 9 });
    const [path, options] = h.fetchMock.mock.calls[0];
    expect(path).toBe("/api/stocktake/items/7/photo");
    expect(options.method).toBe("POST");
    expect(options.headers["content-type"]).toBe("image/jpeg");
  });

  it("removes an item photo", async () => {
    const h = harness();
    h.fetchMock.mockResolvedValueOnce(jsonResponse(200, { image_id: null }));
    const result = await h.editor.removePhoto(h.dom.window.StocktakeApi, 7);
    expect(result).toEqual({ image_id: null });
    const [path, options] = h.fetchMock.mock.calls[0];
    expect(path).toBe("/api/stocktake/items/7/photo");
    expect(options.method).toBe("DELETE");
  });
});

describe("Catalogue integration", () => {
  it("adds the High TO tab and the Add item control", () => {
    const h = harness();
    const html = h.catalogue.listHtml(catalogue(), { tab: "items" });
    expect(html).toContain("High TO");
    expect(html).toContain("Add item");
  });

  it("renders the High TO panel with the switch and the item list", () => {
    const h = harness();
    const html = h.catalogue.listHtml(catalogue(), { tab: "high-to" });
    expect(html).toContain("On since 15 Dec");
    expect(html).toContain("50 to 58");
  });

  it("rejects a blank High TO percentage and keeps the validation message", async () => {
    const h = harness();
    await expect(h.highTo.savePct(h.dom.window.StocktakeApi, item(), "")).rejects.toThrow("whole number");
    expect(h.fetchMock).not.toHaveBeenCalled();
    const controller = h.catalogue.mount({ root: h.root, document: h.dom.window.document });
    controller.state.catalogue = catalogue();
    await controller.setHighToPct(1, "150");
    expect(controller.state.error).toContain("whole number");
  });

  it("gives every item row an edit control", () => {
    const h = harness();
    const html = h.catalogue.itemRowHtml(item(), catalogue());
    expect(html).toContain('data-action="edit-item"');
    expect(html).toContain('data-item-id="1"');
  });
});
