import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "suppliers.js", "catalogue.js"].map((name) =>
  readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  catalogue: any;
  suppliers: any;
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
    suppliers: (dom.window as any).StocktakeSuppliers,
    root: dom.window.document.getElementById("stocktake-catalogue") as HTMLElement,
    fetchMock,
  };
  open = h;
  return h;
}

function category(id: number, name: string) {
  return { id, name };
}

function supplier(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    code: "WHO-GIVES-A-CRAP",
    name: "Who Gives A Crap",
    email: "orders@example.test",
    phone: "5550 1000",
    website_url: "https://example.test",
    order_days: [1, 4],
    cover_day: null,
    cover_pct: 0,
    active: true,
    ...overrides,
  };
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
      item({ id: 2, name: "Bath Towel", category_id: 2, count_unit: "bundle", par: 145, supplier_id: 2, purchase_price: null, count_frequency: "daily" }),
      item({ id: 3, name: "Handwash Tablet", count_unit: "pack", par: 4, supplier_id: null, purchase_price: null }),
      item({ id: 4, name: "Pump - Handwash (Foam)", count_unit: "piece", par: null, supplier_id: null, purchase_price: null, count_frequency: "monthly" }),
      item({ id: 5, name: "Old Soap", count_unit: "bar", par: 10, purchase_price: 2.5, count_frequency: "weekly", active: false }),
    ],
    suppliers: [
      supplier(),
      supplier({ id: 2, code: "CAPITAL-LINEN", name: "Capital Linen", order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 10 }),
      supplier({ id: 3, code: "OLD-SUPPLIER", name: "Old Supplier", order_days: [1], active: false }),
    ],
    categories: [category(1, "Consumables"), category(2, "Linen stock")],
    high_to: { on: false, since: null },
    missing: { par: 1, supplier: 2, price: 3 },
    ...overrides,
  };
}

function mount(h: Harness) {
  return h.catalogue.mount({ root: h.root, document: h.dom.window.document });
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("S11 catalogue items", () => {
  it("shows the catalogue header, totals and tabs", () => {
    const h = harness();
    const html = h.catalogue.listHtml(catalogue(), { tab: "items" });
    expect(html).toContain("Catalogue");
    expect(html).toContain("Admin");
    expect(html).toContain("5 items");
    expect(html).toContain("3 suppliers");
    expect(html).toContain("Items");
    expect(html).toContain("Suppliers");
  });

  it("renders an item row with photo placeholder, category, unit, PAR, supplier, price, frequency and status", () => {
    const h = harness();
    const html = h.catalogue.itemRowHtml(item(), catalogue());
    expect(html).toContain("Toilet Paper");
    expect(html).toContain("Consumables");
    expect(html).toContain("box");
    expect(html).toContain("50");
    expect(html).toContain("Who Gives A Crap");
    expect(html).toContain("$60.00");
    expect(html).toContain("Twice weekly");
    expect(html).toContain("Active");
    expect(html).toContain("No photo");
  });

  it("marks missing PAR, supplier and price", () => {
    const h = harness();
    const html = h.catalogue.itemRowHtml(item({ id: 4, name: "Pump - Handwash (Foam)", par: null, supplier_id: null, purchase_price: null }), catalogue());
    expect(html).toContain("No PAR");
    expect(html).toContain("No supplier");
    expect(html).toContain("No price");
  });

  it("filters by search, category and missing data", () => {
    const h = harness();
    const data = catalogue();
    expect(h.catalogue.filterItems(data.items, { query: "towel" })).toHaveLength(1);
    expect(h.catalogue.filterItems(data.items, { categoryId: 1 })).toHaveLength(4);
    expect(h.catalogue.filterItems(data.items, { missing: "par" })).toHaveLength(data.missing.par);
    expect(h.catalogue.filterItems(data.items, { missing: "supplier" })).toHaveLength(data.missing.supplier);
    expect(h.catalogue.filterItems(data.items, { missing: "price" })).toHaveLength(data.missing.price);
  });

  it("shows missing filter buttons with returned totals and pressed state", () => {
    const h = harness();
    const html = h.catalogue.missingFiltersHtml(catalogue(), "supplier");
    expect(html).toContain("No PAR");
    expect(html).toContain("No supplier");
    expect(html).toContain("No price");
    expect(html).toContain(">1<");
    expect(html).toContain(">2<");
    expect(html).toContain(">3<");
    expect(html).toContain('data-missing="supplier" aria-pressed="true"');
  });

  it("shows a loading state before the catalogue arrives", () => {
    const h = harness();
    const html = h.catalogue.listHtml(null, { tab: "items", loading: true });
    expect(html).toContain("Loading catalogue");
  });

  it("shows an empty state when filters match nothing", () => {
    const h = harness();
    const html = h.catalogue.listHtml(catalogue(), { tab: "items", query: "zzz" });
    expect(html).toContain("No items");
  });

  it("lists categories with add and rename controls", () => {
    const h = harness();
    const html = h.catalogue.listHtml(catalogue(), { tab: "items" });
    expect(html).toContain("Categories");
    expect(html).toContain("Add category");
    expect(html).toContain('data-action="rename-category"');
    expect(html).toContain('value="Consumables"');
  });

  it("escapes hostile item names", () => {
    const h = harness();
    const html = h.catalogue.itemRowHtml(item({ name: '<img src=x onerror="alert(1)">' }), catalogue());
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&" + "lt;img src=x");
  });
});

describe("S12 catalogue suppliers", () => {
  it("formats order days and weekend cover", () => {
    const h = harness();
    expect(h.suppliers.orderDaysLabel([1, 2, 3, 4, 5, 6, 7])).toBe("Mon to Sun");
    expect(h.suppliers.orderDaysLabel([1, 4])).toBe("Mon Thu");
    expect(h.suppliers.orderDaysLabel([])).toBe("None");
    expect(h.suppliers.coverLabel(supplier({ cover_day: 4, cover_pct: 10 }))).toBe("Thu +10%");
    expect(h.suppliers.coverLabel(supplier())).toBe("None");
  });

  it("renders supplier rows with order days, cover and status", () => {
    const h = harness();
    const active = h.suppliers.supplierRowHtml(supplier({ id: 2, name: "Capital Linen", order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 10 }));
    expect(active).toContain("Capital Linen");
    expect(active).toContain("Mon to Sun");
    expect(active).toContain("Thu +10%");
    expect(active).toContain("Active");
    const inactive = h.suppliers.supplierRowHtml(supplier({ id: 3, name: "Old Supplier", active: false }));
    expect(inactive).toContain("Inactive");
  });

  it("shows the supplier list with an add control and cover note", () => {
    const h = harness();
    const html = h.catalogue.listHtml(catalogue(), { tab: "suppliers" });
    expect(html).toContain("Add supplier");
    expect(html).toContain("Weekend cover raises PAR");
    expect(html).toContain("Capital Linen");
  });

  it("builds a supplier form with contact fields, website, order days, cover and active state", () => {
    const h = harness();
    const html = h.suppliers.formHtml(supplier({ id: 2, name: "Capital Linen", order_days: [1, 2, 3, 4, 5, 6, 7], cover_day: 4, cover_pct: 10 }));
    expect(html).toContain('name="name"');
    expect(html).toContain('name="email"');
    expect(html).toContain('name="phone"');
    expect(html).toContain('name="website_url"');
    expect(html).toContain('name="order_days"');
    expect(html).toContain('name="cover_day"');
    expect(html).toContain('name="cover_pct"');
    expect(html).toContain('name="active"');
    expect(html).toContain('name="order_days" value="4" checked');
    expect(html).toContain('value="4" selected');
  });

  it("refuses a supplier with no order day", () => {
    const h = harness();
    const errors = h.suppliers.validateForm({ name: "New Supplier", order_days: [], cover_day: null, cover_pct: 0, active: true });
    expect(errors.order_days).toBeTruthy();
  });

  it("refuses an invalid cover percentage and a blank name", () => {
    const h = harness();
    const errors = h.suppliers.validateForm({ name: "  ", order_days: [1], cover_day: null, cover_pct: 101, active: true });
    expect(errors.name).toBeTruthy();
    expect(errors.cover_pct).toBeTruthy();
  });

  it("accepts a valid supplier", () => {
    const h = harness();
    const errors = h.suppliers.validateForm({ name: "New Supplier", email: null, phone: null, website_url: null, order_days: [1, 4], cover_day: 4, cover_pct: 10, active: true });
    expect(errors).toEqual({});
  });

  it("keeps the supplier form open when the server refuses the name", async () => {
    const h = harness();
    const onSave = vi.fn(async () => {
      throw { code: "name_taken" };
    });
    const dialog = h.suppliers.openForm({
      supplier: null,
      document: h.dom.window.document,
      onSave,
      messageFor: () => "That name is already used.",
    });
    const name = dialog.element.querySelector('input[name="name"]') as HTMLInputElement;
    name.value = "Capital Linen";
    const monday = dialog.element.querySelector('input[name="order_days"][value="1"]') as HTMLInputElement;
    monday.checked = true;
    (dialog.element.querySelector('button[data-value="save"]') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(dialog.element.hidden).toBe(false);
    expect(dialog.element.textContent).toContain("That name is already used.");
  });
});

describe("catalogue page", () => {
  it("loads the catalogue and switches to suppliers", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/catalogue") return jsonResponse(200, catalogue());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    expect(h.root.textContent).toContain("Toilet Paper");
    controller.setTab("suppliers");
    expect(h.root.textContent).toContain("Capital Linen");
  });

  it("adds a supplier and reloads the catalogue", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string, options: any) => {
      if (url === "/api/stocktake/catalogue") return jsonResponse(200, catalogue());
      if (url === "/api/stocktake/suppliers" && options.method === "POST") return jsonResponse(201, supplier({ id: 9, name: "New Supplier" }));
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    await controller.saveSupplier({ name: "New Supplier", order_days: [1], cover_day: null, cover_pct: 0, active: true }, null);
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/suppliers",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ name: "New Supplier", order_days: [1], cover_day: null, cover_pct: 0, active: true }) }),
    );
    expect(h.fetchMock.mock.calls.filter(([url]) => url === "/api/stocktake/catalogue")).toHaveLength(2);
  });

  it("edits a supplier with PUT", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string, options: any) => {
      if (url === "/api/stocktake/catalogue") return jsonResponse(200, catalogue());
      if (url === "/api/stocktake/suppliers/2" && options.method === "PUT") return jsonResponse(200, supplier({ id: 2, name: "Capital Linen" }));
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    await controller.saveSupplier({ name: "Capital Linen", order_days: [1, 4], cover_day: 4, cover_pct: 10, active: true }, supplier({ id: 2, name: "Capital Linen" }));
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/suppliers/2",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("shows a save failure without losing the list", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/catalogue") return jsonResponse(200, catalogue());
      return jsonResponse(409, { error: "Name taken", code: "name_taken" });
    });
    const controller = mount(h);
    await controller.load();
    await controller.saveSupplier({ name: "Capital Linen", order_days: [1], cover_day: null, cover_pct: 0, active: true }, null);
    expect(controller.state.error).toBe("That name is already used.");
    expect(h.root.textContent).toContain("That name is already used.");
    expect(h.root.textContent).toContain("Toilet Paper");
  });

  it("adds and renames a category", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async (url: string, options: any) => {
      if (url === "/api/stocktake/catalogue") return jsonResponse(200, catalogue());
      if (url === "/api/stocktake/categories" && options.method === "POST") return jsonResponse(201, category(3, "Cleaning"));
      if (url === "/api/stocktake/categories/1" && options.method === "PUT") return jsonResponse(200, category(1, "Supplies"));
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    await controller.addCategory("Cleaning");
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/categories",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ name: "Cleaning" }) }),
    );
    await controller.renameCategory(1, "Supplies");
    expect(h.fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/categories/1",
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ name: "Supplies" }) }),
    );
  });
});
