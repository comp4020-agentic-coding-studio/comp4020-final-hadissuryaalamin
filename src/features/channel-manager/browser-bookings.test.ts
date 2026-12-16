import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "bookings.js"].map((name) =>
  readFileSync(new URL("../../../public/channel-manager/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  bookings: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
}

let open: Harness | null = null;

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function harness(): Harness {
  const dom = new JSDOM(
    '<!doctype html><html><body><main id="cm-bookings" class="cm-page"></main></body></html>',
    { url: "http://localhost/cm-bookings.html", runScripts: "outside-only" },
  );
  (dom.window as any).StayCrew = {
    icon: (name: string) => '<svg class="icon" data-icon="' + name + '" aria-hidden="true"></svg>',
  };
  for (const source of SOURCES) dom.window.eval(source);
  const fetchMock = vi.fn(async () => jsonResponse(200, {}));
  (dom.window as any).fetch = fetchMock;
  const h = {
    dom,
    bookings: (dom.window as any).ChannelManagerBookings,
    root: dom.window.document.getElementById("cm-bookings") as HTMLElement,
    fetchMock,
  };
  open = h;
  return h;
}

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    property_id: 1,
    property_name: "Harbour View Studio",
    guest_name: "Liam Chen",
    adults: 2,
    children: 0,
    ota_name: "Trip.com",
    ota_reservation_code: "TRP-884120",
    status: "confirmed",
    last_revision_type: "new",
    check_in_date: "2026-12-18",
    check_out_date: "2026-12-21",
    nights: 3,
    total_amount: 585,
    currency: "AUD",
    has_conflict: false,
    ...overrides,
  };
}

function detail(overrides: Record<string, unknown> = {}) {
  return {
    ...booking(),
    // The server's detail response has no `nights`; the drawer derives it.
    nights: undefined,
    channex_booking_id: "ch-1",
    latest_revision_id: "7f3a91c2",
    seen_revision_ids: [],
    arrival_hour: "15:00",
    guest_email: "liam.chen@example.com",
    guest_phone: "+00 000 000 000",
    nightly_rates: [
      { date: "2026-12-18", amount: 195 },
      { date: "2026-12-19", amount: 195 },
      { date: "2026-12-20", amount: 195 },
    ],
    notes: "Arriving late after a flight.",
    revision_updated_at: "2026-12-15T09:41:00.000Z",
    acked_at: "2026-12-15T09:41:00.000Z",
    ...overrides,
  };
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    connected_properties: 1,
    total_properties: 3,
    arrivals_next_14_days: 4,
    conflicts: 0,
    ...overrides,
  };
}

function syncState(overrides: Record<string, unknown> = {}) {
  return { last_synced_at: "2026-12-15T09:41:00.000Z", any_sync_error: false, ...overrides };
}

function response(overrides: Record<string, unknown> = {}) {
  return { bookings: [booking()], summary: summary(), sync: syncState(), ...overrides };
}

function mockApi(h: Harness, handler: (url: string, options?: any) => Response | Promise<Response>) {
  h.fetchMock.mockImplementation(async (url: string, options?: any) => handler(String(url), options));
}

function defaultHandler(url: string) {
  const parsed = new URL(url, "http://localhost");
  if (parsed.pathname === "/api/channel-manager/properties") {
    return jsonResponse(200, {
      properties: [
        { property_id: 1, name: "Harbour View Studio" },
        { property_id: 2, name: "Bondi Loft 4" },
      ],
    });
  }
  if (parsed.pathname === "/api/channel-manager/bookings/sync") return jsonResponse(200, { processed: 0 });
  if (parsed.pathname === "/api/channel-manager/bookings") return jsonResponse(200, response());
  if (parsed.pathname.startsWith("/api/channel-manager/bookings/")) return jsonResponse(200, detail());
  return jsonResponse(404, { error: "Not found", code: "not_found" });
}

function mount(h: Harness, options: Record<string, unknown> = {}) {
  return h.bookings.mount({
    root: h.root,
    document: h.dom.window.document,
    window: h.dom.window,
    now: () => Date.parse("2026-12-15T09:43:00.000Z"),
    ...options,
  });
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

function bookingCalls(h: Harness) {
  return h.fetchMock.mock.calls.filter(
    ([url]) => new URL(String(url), "http://localhost").pathname === "/api/channel-manager/bookings",
  );
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("CM1 bookings workspace", () => {
  it("renders the stats and both banners from the list response", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") return jsonResponse(200, { properties: [] });
      if (parsed.pathname === "/api/channel-manager/bookings") {
        return jsonResponse(
          200,
          response({ summary: summary({ conflicts: 1 }), sync: syncState({ any_sync_error: true }) }),
        );
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    const statNumbers = h.root.querySelectorAll(".cm-stat-number");
    const statUnits = h.root.querySelectorAll(".cm-stat-unit");
    expect(Array.from(statNumbers).map((el) => el.textContent)).toEqual(["1", "4", "1"]);
    expect(Array.from(statUnits).map((el) => el.textContent)).toEqual([
      "of 3 properties",
      "next 14 days",
      "needs action",
    ]);
    expect(h.root.querySelector(".cm-stat-danger")).not.toBeNull();
    expect(h.root.textContent).toContain("Last synced 2 min ago");
    expect(h.root.textContent).toContain("Channex sync error");
    expect(h.root.textContent).toContain("Retry sync");
    expect(h.root.textContent).toContain("Simultaneous OTA booking conflict");
    expect(h.root.textContent).toContain("Sync bookings now");
  });

  it("fills the four window counts in parallel", async () => {
    const h = harness();
    const lengths: Record<string, number> = { upcoming: 4, current: 1, checkouts: 1, all: 6 };
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") return jsonResponse(200, { properties: [] });
      if (parsed.pathname === "/api/channel-manager/bookings") {
        const window = parsed.searchParams.get("window") || "all";
        return jsonResponse(
          200,
          response({
            bookings: Array.from({ length: lengths[window] }, (_, index) => booking({ id: index + 1 })),
          }),
        );
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    expect(h.root.textContent).toContain("Upcoming (4)");
    expect(h.root.textContent).toContain("Current stays (1)");
    expect(h.root.textContent).toContain("Check-outs (1)");
    expect(h.root.textContent).toContain("All (6)");
  });

  it("sends only the filters that are set", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    controller.state.filters = {
      propertyId: "2",
      status: "modified",
      window: "current",
      from: "2026-12-18",
      to: "2026-12-21",
      q: "liam",
      conflictOnly: true,
    };
    await controller.load();
    const calls = bookingCalls(h);
    expect(calls).toHaveLength(4);
    for (const [url] of calls) {
      const params = new URL(String(url), "http://localhost").searchParams;
      expect(params.get("propertyId")).toBe("2");
      expect(params.get("status")).toBe("modified");
      expect(params.get("from")).toBe("2026-12-18");
      expect(params.get("to")).toBe("2026-12-21");
      expect(params.get("q")).toBe("liam");
      expect(params.get("conflictOnly")).toBe("true");
      expect(params.get("window")).toBeTruthy();
    }

    controller.state.filters = {
      propertyId: "",
      status: "",
      window: "upcoming",
      from: "",
      to: "",
      q: "",
      conflictOnly: false,
    };
    h.fetchMock.mockClear();
    await controller.load();
    const nextCalls = bookingCalls(h);
    expect(nextCalls).toHaveLength(4);
    const windows = nextCalls.map(([url]) => new URL(String(url), "http://localhost").searchParams.get("window"));
    expect(windows.sort()).toEqual(["all", "checkouts", "current", "upcoming"]);
    for (const [url] of nextCalls) {
      const params = new URL(String(url), "http://localhost").searchParams;
      expect(params.has("propertyId")).toBe(false);
      expect(params.has("status")).toBe(false);
      expect(params.has("from")).toBe(false);
      expect(params.has("to")).toBe(false);
      expect(params.has("q")).toBe(false);
      expect(params.has("conflictOnly")).toBe(false);
    }
  });

  it("shows the conflict, cancelled, modified and confirmed status badges", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") return jsonResponse(200, { properties: [] });
      if (parsed.pathname === "/api/channel-manager/bookings") {
        return jsonResponse(
          200,
          response({
            bookings: [
              booking({ id: 1, guest_name: "Amelia Hart", has_conflict: true }),
              booking({ id: 2, guest_name: "Chloe Wu", status: "cancelled", last_revision_type: "cancelled" }),
              booking({ id: 3, guest_name: "Noah Patel", last_revision_type: "modified" }),
              booking({ id: 4, guest_name: "Liam Chen" }),
            ],
          }),
        );
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    controller.state.filters.window = "all";
    await controller.load();
    expect(h.root.textContent).toContain("Conflict");
    expect(h.root.textContent).toContain("Cancelled");
    expect(h.root.textContent).toContain("Modified");
    expect(h.root.textContent).toContain("Confirmed");
    expect(h.root.querySelector(".cm-conflict")).not.toBeNull();
    expect(h.root.querySelector(".cm-cancelled")).not.toBeNull();
    expect(h.root.querySelector(".cm-modified")).not.toBeNull();
    expect(h.root.querySelector(".cm-confirmed")).not.toBeNull();
    expect(h.root.querySelector(".cm-row-conflict")).not.toBeNull();
    expect(h.root.querySelector(".cm-row-cancelled")).not.toBeNull();
  });

  it("shows the empty state and clears the filters", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") return jsonResponse(200, { properties: [] });
      if (parsed.pathname === "/api/channel-manager/bookings") {
        return jsonResponse(200, response({ bookings: [] }));
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    controller.state.filters = {
      propertyId: "2",
      status: "confirmed",
      window: "all",
      from: "2026-12-18",
      to: "2026-12-21",
      q: "zzz",
      conflictOnly: true,
    };
    await controller.load();
    expect(h.root.textContent).toContain("No bookings match these filters");
    expect(h.root.textContent).toContain("Try another window, property or search.");
    const clear = h.root.querySelector('[data-action="clear-filters"]') as HTMLElement;
    expect(clear).not.toBeNull();
    h.fetchMock.mockClear();
    clear.click();
    await tick();
    expect(controller.state.filters).toEqual({
      propertyId: "",
      status: "",
      window: "upcoming",
      from: "",
      to: "",
      q: "",
      conflictOnly: false,
    });
    const calls = bookingCalls(h);
    expect(calls).toHaveLength(4);
    for (const [url] of calls) {
      const params = new URL(String(url), "http://localhost").searchParams;
      expect(params.has("propertyId")).toBe(false);
      expect(params.has("status")).toBe(false);
      expect(params.has("from")).toBe(false);
      expect(params.has("to")).toBe(false);
      expect(params.has("q")).toBe(false);
      expect(params.has("conflictOnly")).toBe(false);
    }
    const upcoming = calls.find(
      ([url]) => new URL(String(url), "http://localhost").searchParams.get("window") === "upcoming",
    );
    expect(upcoming).toBeTruthy();
  });

  it("flips the Conflicts only switch on click and back on a second click", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    const first = h.root.querySelector('[data-action="toggle-conflicts"]') as HTMLElement;
    expect(first).not.toBeNull();
    expect(first.getAttribute("aria-checked")).toBe("false");
    first.click();
    await tick();
    const second = h.root.querySelector('[data-action="toggle-conflicts"]') as HTMLElement;
    expect(second.getAttribute("aria-checked")).toBe("true");
    second.click();
    await tick();
    const third = h.root.querySelector('[data-action="toggle-conflicts"]') as HTMLElement;
    expect(third.getAttribute("aria-checked")).toBe("false");
  });

  it("shows the error state and reloads on Retry", async () => {
    const h = harness();
    let fail = true;
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") return jsonResponse(200, { properties: [] });
      if (parsed.pathname === "/api/channel-manager/bookings") {
        if (fail && parsed.searchParams.get("window") === "upcoming") {
          return jsonResponse(500, { error: "Boom", code: "channex_upstream_error" });
        }
        return jsonResponse(200, response());
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    expect(h.root.textContent).toContain("Channex could not be reached.");
    const retry = h.root.querySelector('[data-action="retry"]') as HTMLElement;
    expect(retry).not.toBeNull();
    fail = false;
    h.fetchMock.mockClear();
    retry.click();
    await tick();
    expect(h.fetchMock.mock.calls.length).toBeGreaterThan(0);
    expect(h.root.textContent).toContain("Liam Chen");
  });

  it("posts a sync and reloads the list", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") return jsonResponse(200, { properties: [] });
      if (parsed.pathname === "/api/channel-manager/bookings/sync") return jsonResponse(200, { processed: 1 });
      if (parsed.pathname === "/api/channel-manager/bookings") {
        return jsonResponse(200, response({ summary: summary({ conflicts: 1 }) }));
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    const button = h.root.querySelector('[data-action="sync"]') as HTMLElement;
    expect(button).not.toBeNull();
    h.fetchMock.mockClear();
    button.click();
    await tick();
    const syncCall = h.fetchMock.mock.calls.find(
      ([url]) => new URL(String(url), "http://localhost").pathname === "/api/channel-manager/bookings/sync",
    );
    expect(syncCall).toBeTruthy();
    expect(syncCall?.[1]?.method).toBe("POST");
    expect(bookingCalls(h).length).toBeGreaterThan(0);
  });

  it("opens the detail drawer by click on the row and by Enter on the row button", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    const row = h.root.querySelector("tr[data-booking-id]") as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.getAttribute("role")).toBeNull();
    expect(row.getAttribute("tabindex")).toBeNull();
    expect(row.getAttribute("aria-label")).toBeNull();
    const button = h.root.querySelector(".cm-row-open") as HTMLElement;
    expect(button).not.toBeNull();
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("aria-label")).toContain("Open booking for Liam Chen");
    row.click();
    await tick();
    expect(h.root.querySelector('[role="dialog"]')).not.toBeNull();
    (h.root.querySelector('[data-action="close-drawer"][data-drawer-close]') as HTMLElement).click();
    await tick();
    expect(h.root.querySelector('[role="dialog"]')).toBeNull();
    const buttonAfter = h.root.querySelector(".cm-row-open") as HTMLElement;
    buttonAfter.focus();
    buttonAfter.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await tick();
    expect(h.root.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("shows the full guest contact and nightly breakdown in the drawer", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    (h.root.querySelector("[data-booking-id]") as HTMLElement).click();
    await tick();
    const dialog = h.root.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain("liam.chen@example.com");
    expect(dialog.textContent).toContain("+00 000 000 000");
    expect(dialog.textContent).toContain("Captured before Channex ack, shown in full for Frontdesk and Admin.");
    expect(dialog.textContent).toContain("Nightly average");
    expect(dialog.textContent).toContain("Acknowledged");
    expect(dialog.textContent).toContain("15:00");
    expect(dialog.textContent).toContain("3 nights");
    expect(dialog.textContent).toContain("2 adults, 0 children");
    expect(dialog.textContent).toContain("Arriving late after a flight.");
    expect(dialog.textContent).toContain("Rev 7f3a91c2");
  });

  it("closes the drawer on Escape and returns focus to the row open button", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    (h.root.querySelector("[data-booking-id]") as HTMLElement).click();
    await tick();
    const close = h.root.querySelector("[data-drawer-close]") as HTMLElement;
    expect(h.dom.window.document.activeElement).toBe(close);
    close.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    expect(h.root.querySelector('[role="dialog"]')).toBeNull();
    const buttonAfter = h.root.querySelector(".cm-row-open") as HTMLElement;
    expect(h.dom.window.document.activeElement).toBe(buttonAfter);
  });

  it("escapes a guest name that contains markup", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") return jsonResponse(200, { properties: [] });
      if (parsed.pathname === "/api/channel-manager/bookings") {
        return jsonResponse(200, response({ bookings: [booking({ guest_name: "<script>alert(1)</script>" })] }));
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    expect(h.root.querySelector("script")).toBeNull();
    const guestCell = h.root.querySelector(".cm-cell-guest") as HTMLElement;
    expect(guestCell.innerHTML).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(guestCell.textContent).toContain("<script>alert(1)</script>");
  });

  it("shows a status region while loading and no sync pill", async () => {
    const h = harness();
    let resolveFetch: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    h.fetchMock.mockImplementation(() => pending);
    const controller = mount(h);
    const loading = controller.load();
    expect(h.root.querySelector('[role="status"]')).not.toBeNull();
    expect(h.root.textContent).not.toContain("Syncing bookings from Channex...");
    resolveFetch(jsonResponse(200, response()));
    await loading;
  });

  it("keeps the search input, focus and caret after the debounced reload", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    const input = h.root.querySelector("#cm-search") as HTMLInputElement;
    expect(input).not.toBeNull();
    input.focus();
    input.value = "liam";
    input.setSelectionRange(2, 4);
    input.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 350));
    await tick();
    const inputAfter = h.root.querySelector("#cm-search");
    expect(inputAfter).toBe(input);
    expect(h.dom.window.document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(2);
    expect(input.selectionEnd).toBe(4);
  });

  it("keeps focus on the property select when it changes", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    const select = h.root.querySelector("#cm-property-filter") as HTMLSelectElement;
    expect(select).not.toBeNull();
    select.focus();
    select.value = "2";
    select.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    await tick();
    const selectAfter = h.root.querySelector("#cm-property-filter");
    expect(selectAfter).toBe(select);
    expect(h.dom.window.document.activeElement).toBe(select);
  });

  it("shows the sync pill only while a sync request runs", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    expect(h.root.querySelector(".cm-sync-pill")).toBeNull();
    let resolveSync: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      resolveSync = resolve;
    });
    h.fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("/bookings/sync")) return pending;
      return defaultHandler(String(url));
    });
    const syncing = controller.syncNow();
    await tick();
    expect(h.root.querySelector(".cm-sync-pill")).not.toBeNull();
    expect(h.root.textContent).toContain("Syncing bookings from Channex...");
    resolveSync(jsonResponse(200, { processed: 0 }));
    await syncing;
    await tick();
    expect(h.root.querySelector(".cm-sync-pill")).toBeNull();
  });

  it("formats the last synced label for each bound", () => {
    const h = harness();
    const api = (h.dom.window as any).ChannelManagerBookings;
    const now = Date.parse("2026-12-15T10:00:00.000Z");
    const at = (ms: number) => new Date(now - ms).toISOString();
    expect(api.lastSyncedLabel({ last_synced_at: null }, () => now)).toBe("Not synced yet");
    expect(api.lastSyncedLabel({ last_synced_at: at(30 * 1000) }, () => now)).toBe("Last synced just now");
    expect(api.lastSyncedLabel({ last_synced_at: at(5 * 60000) }, () => now)).toBe("Last synced 5 min ago");
    expect(api.lastSyncedLabel({ last_synced_at: at(2 * 3600000) }, () => now)).toBe("Last synced 2 h ago");
    expect(api.lastSyncedLabel({ last_synced_at: at(24 * 3600000 + 60000) }, () => now)).toBe(
      "Last synced 1 day ago",
    );
    expect(api.lastSyncedLabel({ last_synced_at: at(3 * 86400000) }, () => now)).toBe(
      "Last synced 3 days ago",
    );
  });
});
