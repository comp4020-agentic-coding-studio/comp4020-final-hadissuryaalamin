import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "count-photos.js", "history.js", "accounts.js"].map((name) =>
  readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  history: any;
  accounts: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
}

let open: Harness | null = null;

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function harness(rootId: string): Harness {
  const dom = new JSDOM(
    '<!doctype html><html><body><main id="' + rootId + '" class="st-page"></main></body></html>',
    { url: "http://localhost/" + rootId + ".html", runScripts: "outside-only" },
  );
  for (const source of SOURCES) dom.window.eval(source);
  const fetchMock = vi.fn(async () => jsonResponse(200, {}));
  (dom.window as any).fetch = fetchMock;
  const h = {
    dom,
    history: (dom.window as any).StocktakeHistory,
    accounts: (dom.window as any).StocktakeAccounts,
    root: dom.window.document.getElementById(rootId) as HTMLElement,
    fetchMock,
  };
  open = h;
  return h;
}

function line(overrides: Record<string, unknown> = {}) {
  return {
    item_id: 1,
    name: "Toilet Paper",
    category: "Consumables",
    count_unit: "box",
    image_id: null,
    supplier_name: "Who Gives A Crap",
    due_reason: "scheduled",
    shelf: 10,
    storage: 36,
    confirmed: true,
    from_last_count: false,
    revision: 1,
    counted_by: { user_id: 2, username: "storekeeper-1" },
    counted_at: "2026-09-18T01:00:00.000Z",
    on_hand: 46,
    incoming: 0,
    par: 50,
    high_to_pct: 0,
    cover_pct: 0,
    effective_par: 50,
    preview_order: 4,
    result: "order",
    no_par: false,
    ...overrides,
  };
}

function count(overrides: Record<string, unknown> = {}) {
  return {
    id: 2,
    count_date: "2026-09-18",
    kind: "regular",
    status: "submitted",
    started_by: { user_id: 2, username: "storekeeper-1" },
    started_at: "2026-09-18T00:00:00.000Z",
    submitted_by: { user_id: 2, username: "storekeeper-1" },
    submitted_at: "2026-09-18T02:00:00.000Z",
    high_to_on: false,
    lines: [
      line(),
      line({ item_id: 2, name: "Tissue", shelf: 6, storage: 30, on_hand: 36 }),
      line({ item_id: 3, name: "Paper Towel", shelf: 5, storage: 9, on_hand: 14 }),
      line({ item_id: 4, name: "Biscuits", shelf: 4, storage: 6, on_hand: 10 }),
      line({ item_id: 5, name: "Milk", shelf: 12, storage: 18, on_hand: 30 }),
      line({ item_id: 6, name: "Wipes", shelf: 20, storage: 70, on_hand: 90 }),
      line({ item_id: 7, name: "Bath Towel", shelf: 100, storage: 45, on_hand: 145 }),
    ],
    photos: [
      { image_id: 11, area: "right_shelf", taken_at: "2026-09-18T01:00:00.000Z", expired: false },
      { image_id: null, area: "back_shelf_2", taken_at: "2026-06-01T01:00:00.000Z", expired: true },
    ],
    ...overrides,
  };
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    id: 2,
    count_date: "2026-09-18",
    kind: "regular",
    submitted_by: { user_id: 2, username: "storekeeper-1" },
    submitted_at: "2026-09-18T02:00:00.000Z",
    line_count: 7,
    photo_count: 8,
    ...overrides,
  };
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("S15 count history", () => {
  it("formats a count date in Sydney terms", () => {
    const h = harness("stocktake-history");
    expect(h.history.formatDate("2026-09-18")).toBe("Friday 18 September");
  });

  it("lists past counts with submitter, item and photo counts", () => {
    const h = harness("stocktake-history");
    const html = h.history.listHtml([summary(), summary({ id: 1, count_date: "2026-09-17", line_count: 62, photo_count: 9 })], 2);
    expect(html).toContain("Friday 18 September");
    expect(html).toContain("storekeeper-1");
    expect(html).toContain("7 items");
    expect(html).toContain("8 photos");
    expect(html).toContain('aria-current="true"');
  });

  it("shows an empty state when there are no counts", () => {
    const h = harness("stocktake-history");
    expect(h.history.listHtml([], null)).toContain("No counts yet");
  });

  it("shows every quantity and the submitter in the detail", () => {
    const h = harness("stocktake-history");
    const html = h.history.detailHtml(count());
    expect(html).toContain("Friday 18 September");
    expect(html).toContain("Submitted by storekeeper-1");
    expect(html).toContain("7 items counted");
    expect(html).toContain("1 of 9 photos left");
    expect(html).toContain("Toilet Paper");
    expect(html).toContain("10");
    expect(html).toContain("36");
    expect(html).toContain("46");
  });

  it("does not limit the detail to five items", () => {
    const h = harness("stocktake-history");
    const html = h.history.detailHtml(count());
    for (const name of ["Toilet Paper", "Tissue", "Paper Towel", "Biscuits", "Milk", "Wipes", "Bath Towel"]) {
      expect(html).toContain(name);
    }
  });

  it("keeps count details when a photo was deleted after 90 days", () => {
    const h = harness("stocktake-history");
    const html = h.history.detailHtml(count());
    expect(html).toContain("Photo deleted after 90 days");
    expect(html).toContain("Back shelf 2");
    expect(html).toContain("/api/stocktake/images/11");
    expect(html).toContain("Toilet Paper");
  });

  it("shows a dash for a quantity that was not entered", () => {
    const h = harness("stocktake-history");
    const html = h.history.detailHtml(count({ lines: [line({ shelf: null, storage: null, on_hand: null })] }));
    expect(html).toContain("—");
  });

  it("loads the newest count and switches to another one", async () => {
    const h = harness("stocktake-history");
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/counts") {
        return jsonResponse(200, { counts: [summary(), summary({ id: 1, count_date: "2026-09-17" })], next_before: null });
      }
      if (url === "/api/stocktake/counts/2") return jsonResponse(200, count());
      if (url === "/api/stocktake/counts/1") return jsonResponse(200, count({ id: 1, count_date: "2026-09-17", lines: [line({ name: "Old Soap" })] }));
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = h.history.mount({ root: h.root, document: h.dom.window.document });
    await controller.load();
    expect(h.root.innerHTML).toContain("Toilet Paper");
    await controller.select(1);
    expect(h.root.innerHTML).toContain("Old Soap");
  });

  it("opens a usable area photo in the accessible viewer", async () => {
    const h = harness("stocktake-history");
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/counts") return jsonResponse(200, { counts: [summary()], next_before: null });
      if (url === "/api/stocktake/counts/2") return jsonResponse(200, count());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = h.history.mount({ root: h.root, document: h.dom.window.document });
    await controller.load();
    const button = h.root.querySelector("[data-photo-src]") as HTMLElement;
    expect(button.tagName).toBe("BUTTON");
    button.click();
    const dialog = h.dom.window.document.querySelector(".st-dialog");
    expect(dialog?.querySelector("img")?.getAttribute("src")).toBe("/api/stocktake/images/11");
  });

  it("appends the next page of counts", async () => {
    const h = harness("stocktake-history");
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/counts") {
        return jsonResponse(200, { counts: [summary()], next_before: 2 });
      }
      if (url === "/api/stocktake/counts?before=2") {
        return jsonResponse(200, { counts: [summary({ id: 1, count_date: "2026-09-17" })], next_before: null });
      }
      if (url === "/api/stocktake/counts/2") return jsonResponse(200, count());
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = h.history.mount({ root: h.root, document: h.dom.window.document });
    await controller.load();
    await controller.loadMore();
    expect(controller.state.counts).toHaveLength(2);
    expect(controller.state.nextBefore).toBeNull();
  });
});

describe("S16 stocktake accounts", () => {
  it("lists accounts with their role and status", () => {
    const h = harness("stocktake-accounts");
    const html = h.accounts.listHtml([
      { user_id: 2, username: "storekeeper-1", role: "storekeeper" },
      { user_id: 3, username: "purchasing-1", role: "purchasing" },
    ]);
    expect(html).toContain("storekeeper-1");
    expect(html).toContain("Storekeeper");
    expect(html).toContain("purchasing-1");
    expect(html).toContain("Purchasing");
    expect(html).toContain("Active");
  });

  it("shows an empty state when there are no accounts", () => {
    const h = harness("stocktake-accounts");
    expect(h.accounts.listHtml([])).toContain("No accounts yet");
  });

  it("renders the create form with the two allowed roles", () => {
    const h = harness("stocktake-accounts");
    const html = h.accounts.formHtml({ username: "", role: "storekeeper" }, {}, "");
    expect(html).toContain("Username");
    expect(html).toContain("Password");
    expect(html).toContain("Storekeeper");
    expect(html).toContain("Purchasing");
    expect(html).toContain("Create account");
    expect(html).not.toContain("Admin");
  });

  it("reads and validates the create form", () => {
    const h = harness("stocktake-accounts");
    const dom = new JSDOM(
      '<form><input name="username" value=" storekeeper-2 "><input name="password" type="password" value=" secret ">' +
        '<input type="radio" name="role" value="storekeeper"><input type="radio" name="role" value="purchasing" checked></form>',
    );
    const input = h.accounts.readForm(dom.window.document.querySelector("form"));
    expect(input).toEqual({ username: "storekeeper-2", password: " secret ", role: "purchasing" });
    expect(h.accounts.validateForm(input)).toEqual({});
    expect(h.accounts.validateForm({ username: "", password: "", role: "admin" }).username).toContain("username");
    expect(h.accounts.validateForm({ username: "", password: "", role: "admin" }).password).toContain("password");
    expect(h.accounts.validateForm({ username: "", password: "", role: "admin" }).role).toContain("role");
  });

  it("creates an account through the account route", async () => {
    const h = harness("stocktake-accounts");
    h.fetchMock.mockResolvedValueOnce(jsonResponse(201, { user_id: 4, username: "storekeeper-2", role: "storekeeper" }));
    const result = await h.accounts.create(h.dom.window.StocktakeApi, {
      username: "storekeeper-2",
      password: "secret",
      role: "storekeeper",
    });
    expect(result.user_id).toBe(4);
    const [path, options] = h.fetchMock.mock.calls[0];
    expect(path).toBe("/api/stocktake/accounts");
    expect(options.method).toBe("POST");
    expect(options.body).toBe(JSON.stringify({ username: "storekeeper-2", password: "secret", role: "storekeeper" }));
  });

  it("shows duplicate username feedback on the username field", async () => {
    const h = harness("stocktake-accounts");
    h.fetchMock.mockImplementation(async (url: string, options: any) => {
      if (url === "/api/stocktake/accounts" && options && options.method === "POST") {
        return jsonResponse(409, { error: "That name is already used.", code: "name_taken" });
      }
      if (url === "/api/stocktake/accounts") return jsonResponse(200, { accounts: [] });
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = h.accounts.mount({ root: h.root, document: h.dom.window.document });
    await controller.load();
    await controller.create({ username: "storekeeper-1", password: "secret", role: "storekeeper" });
    expect(controller.state.errors.username).toContain("already taken");
    expect(h.root.innerHTML).toContain("already taken");
  });

  it("clears the password and reloads after a successful create", async () => {
    const h = harness("stocktake-accounts");
    let created = false;
    h.fetchMock.mockImplementation(async (url: string, options: any) => {
      if (url === "/api/stocktake/accounts" && options && options.method === "POST") {
        created = true;
        return jsonResponse(201, { user_id: 4, username: "storekeeper-2", role: "storekeeper" });
      }
      if (url === "/api/stocktake/accounts") {
        return jsonResponse(200, {
          accounts: created ? [{ user_id: 4, username: "storekeeper-2", role: "storekeeper" }] : [],
        });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = h.accounts.mount({ root: h.root, document: h.dom.window.document });
    await controller.load();
    await controller.create({ username: "storekeeper-2", password: "secret", role: "storekeeper" });
    expect(controller.state.values.password).toBe("");
    expect(controller.state.message).toContain("created");
    expect(h.root.innerHTML).toContain("storekeeper-2");
    expect(h.root.innerHTML).not.toContain("secret");
  });
});
