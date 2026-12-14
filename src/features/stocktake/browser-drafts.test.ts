import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "drafts.js", "count.js"].map((name) =>
  readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"),
);

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface Harness {
  dom: JSDOM;
  count: any;
  drafts: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
  storage: Storage;
}

let open: Harness | null = null;

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function harness(storage: Storage = memoryStorage()): Harness {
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
    drafts: (dom.window as any).StocktakeDrafts,
    root: dom.window.document.getElementById("stocktake-count") as HTMLElement,
    fetchMock,
    storage,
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
  return h.count.mount({ root: h.root, document: h.dom.window.document, storage: h.storage, ...options });
}

function input(h: Harness, field: string) {
  return h.root.querySelector('input[data-field="' + field + '"]') as HTMLInputElement;
}

function putBodies(h: Harness) {
  return h.fetchMock.mock.calls
    .filter(([, init]: any[]) => init && init.method === "PUT")
    .map(([, init]: any[]) => JSON.parse(init.body));
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("draft storage", () => {
  it("round-trips one draft per item and count", () => {
    const h = harness();
    h.drafts.write(h.storage, 7, 1, { shelf: 3, storage: 4, revision: 11 });
    h.drafts.write(h.storage, 7, 2, { shelf: null, storage: 0, revision: 12 });
    expect(h.drafts.read(h.storage, 7)).toEqual({
      1: { shelf: 3, storage: 4, revision: 11 },
      2: { shelf: null, storage: 0, revision: 12 },
    });
    expect(h.drafts.count(h.storage, 7)).toBe(2);
    h.drafts.remove(h.storage, 7, 1);
    expect(h.drafts.read(h.storage, 7)).toEqual({ 2: { shelf: null, storage: 0, revision: 12 } });
    h.drafts.clear(h.storage, 7);
    expect(h.drafts.read(h.storage, 7)).toEqual({});
  });

  it("ignores corrupt or unavailable storage", () => {
    const h = harness();
    h.storage.setItem(h.drafts.key(7), "{not json");
    expect(h.drafts.read(h.storage, 7)).toEqual({});
    const broken: Storage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(h.drafts.read(broken, 7)).toEqual({});
    expect(() => h.drafts.write(broken, 7, 1, { shelf: 1, storage: 2, revision: 3 })).not.toThrow();
  });

  it("keeps top-level error details from the server", async () => {
    const h = harness();
    h.fetchMock.mockImplementation(async () =>
      jsonResponse(409, { error: "Line changed", code: "line_changed", line: line({ revision: 13 }) }),
    );
    const error = await h.dom.window.StocktakeApi.request("/api/stocktake/counts/7/lines/1").catch((caught: any) => caught);
    expect(error.code).toBe("line_changed");
    expect(error.details.line.revision).toBe(13);
  });
});

describe("unsaved entries", () => {
  it("keeps an entry that failed to save and offers a retry", async () => {
    const h = harness();
    const controller = mount(h);
    h.fetchMock.mockImplementation(async (url: string, init: any = {}) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (init.method === "PUT") return jsonResponse(503, { error: "Unavailable", code: "stocktake_unavailable" });
      throw new Error("unexpected " + url);
    });
    await controller.load();
    await controller.saveLine(1, 3, 4);

    expect(h.drafts.read(h.storage, 7)).toEqual({ 1: { shelf: 3, storage: 4, revision: 11 } });
    expect(controller.hasUnsaved()).toBe(true);
    expect(h.root.textContent).toContain("Not saved");
    expect(h.root.querySelector('[data-action="retry"]')).not.toBeNull();
    expect(input(h, "shelf").value).toBe("3");
    expect(input(h, "storage").value).toBe("4");
  });

  it("restores an unsaved draft after a reload", async () => {
    const storage = memoryStorage();
    const first = harness(storage);
    const before = mount(first);
    first.fetchMock.mockImplementation(async (url: string, init: any = {}) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (init.method === "PUT") return jsonResponse(503, { error: "Unavailable", code: "stocktake_unavailable" });
      throw new Error("unexpected " + url);
    });
    await before.load();
    await before.saveLine(1, 3, 4);
    first.dom.window.close();

    const second = harness(storage);
    const after = mount(second);
    second.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      throw new Error("unexpected " + url);
    });
    await after.load();

    expect(input(second, "shelf").value).toBe("3");
    expect(input(second, "storage").value).toBe("4");
    expect(second.root.textContent).toContain("Not saved");
    expect(second.root.querySelector('[data-action="retry"]')).not.toBeNull();
  });

  it("retries with the original revision and clears the draft", async () => {
    const h = harness();
    const controller = mount(h);
    let puts = 0;
    h.fetchMock.mockImplementation(async (url: string, init: any = {}) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (init.method === "PUT") {
        puts += 1;
        if (puts === 1) return jsonResponse(503, { error: "Unavailable", code: "stocktake_unavailable" });
        return jsonResponse(200, { line: line({ shelf: 3, storage: 4, revision: 12, confirmed: true }) });
      }
      throw new Error("unexpected " + url);
    });
    await controller.load();
    await controller.saveLine(1, 3, 4);
    await controller.retry(1);

    expect(putBodies(h)[1]).toEqual({ shelf: 3, storage: 4, revision: 11 });
    expect(h.drafts.read(h.storage, 7)).toEqual({});
    expect(controller.hasUnsaved()).toBe(false);
    expect(h.root.textContent).toContain("Saved");
  });

  it("retries automatically when the connection returns", async () => {
    const h = harness();
    const controller = mount(h);
    let puts = 0;
    h.fetchMock.mockImplementation(async (url: string, init: any = {}) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (init.method === "PUT") {
        puts += 1;
        if (puts === 1) return jsonResponse(503, { error: "Unavailable", code: "stocktake_unavailable" });
        return jsonResponse(200, { line: line({ shelf: 3, storage: 4, revision: 12, confirmed: true }) });
      }
      throw new Error("unexpected " + url);
    });
    await controller.load();
    await controller.saveLine(1, 3, 4);
    h.dom.window.dispatchEvent(new h.dom.window.Event("online"));
    await controller.settled();

    expect(h.drafts.read(h.storage, 7)).toEqual({});
    expect(h.root.textContent).toContain("Saved");
  });
});

describe("conflicts", () => {
  async function conflicted() {
    const h = harness();
    const controller = mount(h);
    let puts = 0;
    h.fetchMock.mockImplementation(async (url: string, init: any = {}) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (init.method === "PUT") {
        puts += 1;
        if (puts === 1) return jsonResponse(503, { error: "Unavailable", code: "stocktake_unavailable" });
        if (puts === 2) {
          return jsonResponse(409, {
            error: "Line changed",
            code: "line_changed",
            line: line({ shelf: 9, storage: 10, revision: 13 }),
          });
        }
        return jsonResponse(200, { line: line({ shelf: 3, storage: 4, revision: 14, confirmed: true }) });
      }
      throw new Error("unexpected " + url);
    });
    await controller.load();
    await controller.saveLine(1, 3, 4);
    await controller.retry(1);
    return { h, controller };
  }

  it("shows both values and keeps the local entry when asked", async () => {
    const { h, controller } = await conflicted();
    expect(h.root.textContent).toContain("This item changed");
    expect(h.root.textContent).toContain("Shelf 3");
    expect(h.root.textContent).toContain("Shelf 9");
    expect(controller.hasUnsaved()).toBe(true);

    (h.root.querySelector('[data-action="keep-mine"]') as HTMLElement).click();
    await controller.settled();

    expect(putBodies(h)[2]).toEqual({ shelf: 3, storage: 4, revision: 13 });
    expect(h.drafts.read(h.storage, 7)).toEqual({});
    expect(h.root.textContent).not.toContain("This item changed");
  });

  it("uses the server value when the Storekeeper chooses it", async () => {
    const { h, controller } = await conflicted();
    (h.root.querySelector('[data-action="use-server"]') as HTMLElement).click();
    await controller.settled();

    expect(input(h, "shelf").value).toBe("9");
    expect(input(h, "storage").value).toBe("10");
    expect(h.drafts.read(h.storage, 7)).toEqual({});
    expect(h.root.textContent).not.toContain("This item changed");
  });

  it("shows the conflict panel on the first save when the line changed", async () => {
    const h = harness();
    const controller = mount(h);
    h.fetchMock.mockImplementation(async (url: string, init: any = {}) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (init.method === "PUT") {
        return jsonResponse(409, {
          error: "Line changed",
          code: "line_changed",
          line: line({ shelf: 9, storage: 10, revision: 13 }),
        });
      }
      throw new Error("unexpected " + url);
    });
    await controller.load();
    await controller.saveLine(1, 3, 4);

    expect(h.root.textContent).toContain("This item changed");
    expect(h.root.textContent).toContain("Shelf 3");
    expect(h.root.textContent).toContain("Shelf 9");
    expect(controller.hasUnsaved()).toBe(true);
    expect(h.drafts.read(h.storage, 7)).toEqual({ 1: { shelf: 3, storage: 4, revision: 11 } });
  });

  it("shows the conflict panel when a confirm is refused", async () => {
    const h = harness();
    const controller = mount(h);
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (url.endsWith("/confirm")) {
        return jsonResponse(409, {
          error: "Line changed",
          code: "line_changed",
          line: line({ shelf: 9, storage: 10, revision: 13 }),
        });
      }
      throw new Error("unexpected " + url);
    });
    await controller.load();
    await controller.confirmLine(1);

    expect(h.root.textContent).toContain("This item changed");
    expect(h.root.textContent).toContain("Shelf 5");
    expect(h.root.textContent).toContain("Shelf 9");
    expect(h.root.textContent).toContain("Not saved");
  });
});

describe("submission guard", () => {
  it("blocks review while an entry is unsaved and unblocks it after a retry", async () => {
    const h = harness();
    const controller = mount(h);
    let puts = 0;
    h.fetchMock.mockImplementation(async (url: string, init: any = {}) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (init.method === "PUT") {
        puts += 1;
        if (puts === 1) return jsonResponse(503, { error: "Unavailable", code: "stocktake_unavailable" });
        return jsonResponse(200, { line: line({ shelf: 3, storage: 4, revision: 12, confirmed: true }) });
      }
      throw new Error("unexpected " + url);
    });
    await controller.load();
    await controller.saveLine(1, 3, 4);

    const blocked = h.root.querySelector('[data-action="review"]') as HTMLButtonElement;
    expect(blocked.disabled).toBe(true);
    expect(blocked.getAttribute("aria-disabled")).toBe("true");
    expect(h.root.textContent).toContain("Save or retry your entries before reviewing.");

    await controller.retry(1);
    const ready = h.root.querySelector('[data-action="review"]') as HTMLButtonElement;
    expect(ready.disabled).toBe(false);
    expect(ready.getAttribute("aria-disabled")).toBeNull();
  });

  it("sends the kept entry before confirming, never a newer revision silently", async () => {
    const h = harness();
    const controller = mount(h);
    let puts = 0;
    h.fetchMock.mockImplementation(async (url: string, init: any = {}) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (init.method === "PUT") {
        puts += 1;
        if (puts === 1) return jsonResponse(503, { error: "Unavailable", code: "stocktake_unavailable" });
        return jsonResponse(200, { line: line({ shelf: 3, storage: 4, revision: 12 }) });
      }
      if (url.endsWith("/confirm")) {
        return jsonResponse(200, { line: line({ shelf: 3, storage: 4, revision: 13, confirmed: true }) });
      }
      throw new Error("unexpected " + url);
    });
    await controller.load();
    await controller.saveLine(1, 3, 4);
    await controller.confirmLine(1);

    expect(putBodies(h)[1]).toEqual({ shelf: 3, storage: 4, revision: 11 });
    const confirm = h.fetchMock.mock.calls.find(([url]: any[]) => String(url).endsWith("/confirm"));
    expect(confirm).toBeDefined();
    expect(JSON.parse((confirm as any[])[1].body)).toEqual({ revision: 12 });
    expect(h.drafts.read(h.storage, 7)).toEqual({});
  });

  it("does not confirm when the kept entry still cannot be saved", async () => {
    const h = harness();
    const controller = mount(h);
    h.fetchMock.mockImplementation(async (url: string, init: any = {}) => {
      if (url === "/api/stocktake/today") return jsonResponse(200, today({ open_count: count() }));
      if (init.method === "PUT") return jsonResponse(503, { error: "Unavailable", code: "stocktake_unavailable" });
      throw new Error("unexpected " + url);
    });
    await controller.load();
    await controller.saveLine(1, 3, 4);
    await controller.confirmLine(1);

    expect(h.fetchMock.mock.calls.some(([url]: any[]) => String(url).endsWith("/confirm"))).toBe(false);
    expect(h.drafts.read(h.storage, 7)).toEqual({ 1: { shelf: 3, storage: 4, revision: 11 } });
  });
});
