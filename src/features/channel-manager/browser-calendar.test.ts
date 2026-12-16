import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "calendar.js"].map((name) =>
  readFileSync(new URL("../../../public/channel-manager/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  calendar: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
}

let open: Harness | null = null;

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function harness(): Harness {
  const dom = new JSDOM(
    '<!doctype html><html><body><main id="cm-calendar" class="cm-page"></main></body></html>',
    { url: "http://localhost/cm-calendar.html", runScripts: "outside-only" },
  );
  (dom.window as any).StayCrew = {
    icon: (name: string) => '<svg class="icon" data-icon="' + name + '" aria-hidden="true"></svg>',
  };
  for (const source of SOURCES) dom.window.eval(source);
  const fetchMock = vi.fn(async () => jsonResponse(200, {}));
  (dom.window as any).fetch = fetchMock;
  const h = {
    dom,
    calendar: (dom.window as any).ChannelManagerCalendar,
    root: dom.window.document.getElementById("cm-calendar") as HTMLElement,
    fetchMock,
  };
  open = h;
  return h;
}

function addDays(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day) + days * 86400000);
  return next.toISOString().slice(0, 10);
}

function property(overrides: Record<string, unknown> = {}) {
  return {
    property_id: 1,
    name: "Harbour View Studio",
    currency: "AUD",
    connection_status: "connected",
    base_rate: 185,
    default_min_stay: 2,
    ...overrides,
  };
}

function day(date: string, overrides: Record<string, unknown> = {}) {
  return {
    date,
    state: "open",
    availability: 1,
    rate: "185.00",
    min_stay_arrival: 2,
    stop_sell: false,
    booking: null,
    block: null,
    ...overrides,
  };
}

function calendarPayload(from: string, to: string, overrides: Record<string, unknown> = {}) {
  const days: any[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) days.push(day(date));
  return { property: property(), days, bookings: [], blocks: [], ...overrides };
}

function mockApi(h: Harness, handler: (url: string, options?: any) => Response | Promise<Response>) {
  h.fetchMock.mockImplementation(async (url: string, options?: any) => handler(String(url), options));
}

function defaultHandler(url: string) {
  const parsed = new URL(url, "http://localhost");
  if (parsed.pathname === "/api/channel-manager/properties") {
    return jsonResponse(200, {
      properties: [property(), property({ property_id: 2, name: "Bondi Loft 4" })],
    });
  }
  if (parsed.pathname === "/api/channel-manager/calendar") {
    const from = parsed.searchParams.get("from") || "";
    const to = parsed.searchParams.get("to") || "";
    return jsonResponse(200, calendarPayload(from, to));
  }
  if (parsed.pathname === "/api/channel-manager/ari") {
    return jsonResponse(200, { updated_days: 1, sync_pending: false });
  }
  if (parsed.pathname.startsWith("/api/channel-manager/blocks")) {
    return jsonResponse(200, { block_id: 3, sync_pending: false });
  }
  return jsonResponse(404, { error: "Not found", code: "not_found" });
}

function mount(h: Harness, options: Record<string, unknown> = {}) {
  return h.calendar.mount({
    root: h.root,
    document: h.dom.window.document,
    window: h.dom.window,
    now: () => Date.parse("2026-12-15T09:00:00"),
    role: "frontdesk",
    ...options,
  });
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

function calendarCalls(h: Harness) {
  return h.fetchMock.mock.calls.filter(
    ([url]) => new URL(String(url), "http://localhost").pathname === "/api/channel-manager/calendar",
  );
}

function ariCalls(h: Harness) {
  return h.fetchMock.mock.calls.filter(
    ([url]) => new URL(String(url), "http://localhost").pathname === "/api/channel-manager/ari",
  );
}

function blockCalls(h: Harness) {
  return h.fetchMock.mock.calls.filter(([url]) =>
    new URL(String(url), "http://localhost").pathname.startsWith("/api/channel-manager/blocks"),
  );
}

function setValue(h: Harness, selector: string, value: string) {
  const el = h.root.querySelector(selector) as HTMLInputElement;
  el.value = value;
}

function submitForm(h: Harness, name: string) {
  const form = h.root.querySelector('[data-form="' + name + '"]') as HTMLFormElement;
  form.dispatchEvent(new h.dom.window.Event("submit", { bubbles: true, cancelable: true }));
}

function lastCalendarParams(h: Harness) {
  const calls = calendarCalls(h);
  return new URL(String(calls[calls.length - 1][0]), "http://localhost").searchParams;
}

function blockedCalendarHandler(url: string) {
  const parsed = new URL(url, "http://localhost");
  if (parsed.pathname === "/api/channel-manager/properties") {
    return jsonResponse(200, { properties: [property()] });
  }
  if (parsed.pathname === "/api/channel-manager/calendar") {
    const from = parsed.searchParams.get("from") || "";
    const to = parsed.searchParams.get("to") || "";
    const days: any[] = [];
    for (let date = from; date <= to; date = addDays(date, 1)) days.push(day(date));
    const blockStart = addDays(from, 2);
    const blockEnd = addDays(from, 4);
    for (let index = 0; index < days.length; index += 1) {
      if (days[index].date >= blockStart && days[index].date < blockEnd) {
        days[index] = day(days[index].date, {
          state: "blocked",
          availability: 0,
          block: { id: 3, kind: "maintenance", label: "AC service" },
        });
      }
    }
    return jsonResponse(200, {
      property: property(),
      days,
      bookings: [],
      blocks: [{ id: 3, kind: "maintenance", label: "AC service", start_date: blockStart, end_date: blockEnd }],
    });
  }
  if (parsed.pathname === "/api/channel-manager/blocks/3") {
    return jsonResponse(200, { block_id: 3, sync_pending: false });
  }
  return jsonResponse(404, { error: "Not found", code: "not_found" });
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("CM3 calendar and ARI workspace", () => {
  it("renders 14 day tiles with the open, booked, blocked and stop-sell badges", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/calendar") {
        const from = parsed.searchParams.get("from") || "";
        const to = parsed.searchParams.get("to") || "";
        const days: any[] = [];
        for (let date = from; date <= to; date = addDays(date, 1)) days.push(day(date));
        days[1] = day(days[1].date, {
          state: "booked",
          availability: 0,
          rate: "195.00",
          booking: {
            id: 1,
            guest_name: "Liam Chen",
            ota_name: "Trip.com",
            check_in_date: days[1].date,
            check_out_date: addDays(days[1].date, 1),
          },
        });
        days[2] = day(days[2].date, {
          state: "blocked",
          availability: 0,
          block: { id: 3, kind: "maintenance", label: "AC service" },
        });
        days[3] = day(days[3].date, { stop_sell: true });
        return jsonResponse(200, { property: property(), days, bookings: [], blocks: [] });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    expect(h.root.querySelectorAll(".cm-day")).toHaveLength(14);
    expect(h.root.querySelector(".cm-day-open .cm-status")?.textContent).toContain("Open");
    expect(h.root.querySelector(".cm-day-booked .cm-status")?.textContent).toContain("Booked");
    expect(h.root.querySelector(".cm-day-blocked .cm-status")?.textContent).toContain("Blocked");
    expect(h.root.querySelector(".cm-day-stop_sell .cm-status")?.textContent).toContain("Stop sell");
    expect(h.root.querySelector(".cm-day-booked")?.textContent).toContain("Liam Chen · Trip.com");
    expect(h.root.querySelector(".cm-day-blocked")?.textContent).toContain("Maintenance: AC service");
    expect(h.root.querySelector(".cm-day-stop_sell")?.textContent).toContain("Closed to OTA sale");
    expect(h.root.textContent).toContain("Open = can be sold");
    expect(h.root.textContent).toContain("Blocked = manual block, closed on all OTAs");
  });

  it("shows the nightly rate and minimum stay on each tile", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/calendar") {
        const from = parsed.searchParams.get("from") || "";
        const to = parsed.searchParams.get("to") || "";
        const days: any[] = [];
        for (let date = from; date <= to; date = addDays(date, 1)) days.push(day(date));
        days[0] = day(days[0].date, { rate: "185.00", min_stay_arrival: 2 });
        days[1] = day(days[1].date, { rate: "220.00", min_stay_arrival: 3 });
        return jsonResponse(200, { property: property(), days, bookings: [], blocks: [] });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    expect(h.root.textContent).toContain("AUD 185 · 2n min");
    expect(h.root.textContent).toContain("AUD 220 · 3n min");
  });

  it("requests the shifted range on Previous and Next and resets on Today", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    const initialFrom = controller.state.from;
    const initialTo = controller.state.to;
    expect(initialFrom).toBe("2026-12-15");
    expect(initialTo).toBe("2026-12-28");

    h.fetchMock.mockClear();
    (h.root.querySelector('[data-action="next-range"]') as HTMLElement).click();
    await tick();
    expect(lastCalendarParams(h).get("from")).toBe(addDays(initialFrom, 14));
    expect(lastCalendarParams(h).get("to")).toBe(addDays(initialTo, 14));

    h.fetchMock.mockClear();
    (h.root.querySelector('[data-action="previous-range"]') as HTMLElement).click();
    await tick();
    expect(lastCalendarParams(h).get("from")).toBe(initialFrom);
    expect(lastCalendarParams(h).get("to")).toBe(initialTo);

    h.fetchMock.mockClear();
    (h.root.querySelector('[data-action="next-range"]') as HTMLElement).click();
    await tick();
    (h.root.querySelector('[data-action="today-range"]') as HTMLElement).click();
    await tick();
    expect(lastCalendarParams(h).get("from")).toBe(initialFrom);
    expect(lastCalendarParams(h).get("to")).toBe(initialTo);
  });

  it("requests the other property when the property select changes", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    expect(controller.state.propertyId).toBe("1");
    expect(lastCalendarParams(h).get("propertyId")).toBe("1");

    const select = h.root.querySelector("#cm-calendar-property") as HTMLSelectElement;
    expect(select).not.toBeNull();
    select.value = "2";
    select.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    await tick();
    expect(controller.state.propertyId).toBe("2");
    expect(lastCalendarParams(h).get("propertyId")).toBe("2");
  });

  it("sends only the filled rates fields and validates before sending", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();

    setValue(h, "#cm-rates-from", "2026-12-22");
    setValue(h, "#cm-rates-to", "2026-12-28");
    setValue(h, "#cm-rates-rate", "240");
    h.fetchMock.mockClear();
    submitForm(h, "rates");
    await tick();
    const putCall = ariCalls(h).find(([, options]) => options?.method === "PUT");
    expect(putCall).toBeTruthy();
    const body = JSON.parse(String(putCall?.[1]?.body));
    expect(body).toEqual({ property_id: 1, start_date: "2026-12-22", end_date: "2026-12-28", rate: 240 });
    expect(body.min_stay_arrival).toBeUndefined();
    expect(body.stop_sell).toBeUndefined();

    // To before From is refused in the browser.
    h.fetchMock.mockClear();
    setValue(h, "#cm-rates-from", "2026-12-28");
    setValue(h, "#cm-rates-to", "2026-12-22");
    submitForm(h, "rates");
    await tick();
    expect(ariCalls(h)).toHaveLength(0);
    const toInput = h.root.querySelector("#cm-rates-to") as HTMLInputElement;
    expect(toInput.getAttribute("aria-invalid")).toBe("true");
    expect(toInput.getAttribute("aria-describedby")).toBe("cm-rates-to-error");
    expect(h.root.querySelector("#cm-rates-to-error")?.textContent).toContain("must not be before");

    // A rate must be above 0.
    h.fetchMock.mockClear();
    setValue(h, "#cm-rates-from", "2026-12-22");
    setValue(h, "#cm-rates-to", "2026-12-28");
    setValue(h, "#cm-rates-rate", "0");
    submitForm(h, "rates");
    await tick();
    expect(ariCalls(h)).toHaveLength(0);
    expect(h.root.querySelector("#cm-rates-rate-error")?.textContent).toContain("above 0");

    // The minimum stay is a whole number from 1 to 365.
    h.fetchMock.mockClear();
    setValue(h, "#cm-rates-rate", "240");
    setValue(h, "#cm-rates-min", "2.5");
    submitForm(h, "rates");
    await tick();
    expect(ariCalls(h)).toHaveLength(0);
    expect(h.root.querySelector("#cm-rates-min-error")?.textContent).toContain("whole number from 1 to 365");

    // At least one change is required.
    h.fetchMock.mockClear();
    setValue(h, "#cm-rates-min", "");
    setValue(h, "#cm-rates-rate", "");
    submitForm(h, "rates");
    await tick();
    expect(ariCalls(h)).toHaveLength(0);
    expect(h.root.querySelector("#cm-rates-rate-error")?.textContent).toContain(
      "Change a rate, a minimum stay or stop sell",
    );

    // At most 366 days at a time.
    h.fetchMock.mockClear();
    setValue(h, "#cm-rates-from", "2026-01-01");
    setValue(h, "#cm-rates-to", "2027-01-02");
    setValue(h, "#cm-rates-rate", "240");
    submitForm(h, "rates");
    await tick();
    expect(ariCalls(h)).toHaveLength(0);
    expect(h.root.querySelector("#cm-rates-to-error")?.textContent).toContain("at most 366 days");

    // Stop sell is sent only after the switch was touched.
    h.fetchMock.mockClear();
    (h.root.querySelector('[data-action="toggle-stop-sell"]') as HTMLElement).click();
    await tick();
    expect(h.root.querySelector('[data-action="toggle-stop-sell"]')?.getAttribute("aria-checked")).toBe("true");
    setValue(h, "#cm-rates-from", "2026-12-22");
    setValue(h, "#cm-rates-to", "2026-12-28");
    setValue(h, "#cm-rates-rate", "");
    submitForm(h, "rates");
    await tick();
    const stopCall = ariCalls(h).find(([, options]) => options?.method === "PUT");
    expect(stopCall).toBeTruthy();
    expect(JSON.parse(String(stopCall?.[1]?.body))).toEqual({
      property_id: 1,
      start_date: "2026-12-22",
      end_date: "2026-12-28",
      stop_sell: true,
    });
  });

  it("validates End after Start and posts the right block body", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();

    setValue(h, "#cm-block-start", "2026-12-26");
    setValue(h, "#cm-block-end", "2026-12-28");
    (h.root.querySelector("#cm-block-kind") as HTMLSelectElement).value = "owner_stay";
    setValue(h, "#cm-block-label", "Owner holiday");
    h.fetchMock.mockClear();
    submitForm(h, "block");
    await tick();
    const postCall = blockCalls(h).find(([, options]) => options?.method === "POST");
    expect(postCall).toBeTruthy();
    expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({
      property_id: 1,
      start_date: "2026-12-26",
      end_date: "2026-12-28",
      kind: "owner_stay",
      label: "Owner holiday",
    });

    // End before Start is refused in the browser.
    h.fetchMock.mockClear();
    setValue(h, "#cm-block-start", "2026-12-28");
    setValue(h, "#cm-block-end", "2026-12-26");
    submitForm(h, "block");
    await tick();
    expect(blockCalls(h)).toHaveLength(0);
    const endInput = h.root.querySelector("#cm-block-end") as HTMLInputElement;
    expect(endInput.getAttribute("aria-invalid")).toBe("true");
    expect(endInput.getAttribute("aria-describedby")).toBe("cm-block-end-error");
    expect(h.root.querySelector("#cm-block-end-error")?.textContent).toContain("must be after");
  });

  it("loads a block into the form in edit mode and saves with PUT", async () => {
    const h = harness();
    mockApi(h, blockedCalendarHandler);
    const controller = mount(h);
    await controller.load();
    const edit = h.root.querySelector('[data-action="edit-block"]') as HTMLElement;
    expect(edit).not.toBeNull();
    edit.click();
    await tick();
    expect(h.root.querySelector("#cm-block-title")?.textContent).toContain("Edit block");
    expect(h.root.querySelector('[data-form="block"] button[type="submit"]')?.textContent).toContain("Save block");
    expect(h.root.querySelector('[data-action="cancel-edit"]')).not.toBeNull();
    expect((h.root.querySelector("#cm-block-start") as HTMLInputElement).value).toBe(
      addDays(controller.state.from, 2),
    );
    expect((h.root.querySelector("#cm-block-end") as HTMLInputElement).value).toBe(
      addDays(controller.state.from, 4),
    );
    expect((h.root.querySelector("#cm-block-kind") as HTMLSelectElement).value).toBe("maintenance");
    expect((h.root.querySelector("#cm-block-label") as HTMLInputElement).value).toBe("AC service");

    setValue(h, "#cm-block-label", "AC service rescheduled");
    h.fetchMock.mockClear();
    submitForm(h, "block");
    await tick();
    const putCall = blockCalls(h).find(([, options]) => options?.method === "PUT");
    expect(putCall).toBeTruthy();
    expect(new URL(String(putCall?.[0]), "http://localhost").pathname).toBe("/api/channel-manager/blocks/3");
    expect(JSON.parse(String(putCall?.[1]?.body))).toEqual({
      start_date: addDays(controller.state.from, 2),
      end_date: addDays(controller.state.from, 4),
      kind: "maintenance",
      label: "AC service rescheduled",
    });
    expect(h.root.querySelector("#cm-block-title")?.textContent).toContain("Block dates");
  });

  it("asks in place before unblocking and cancels without deleting", async () => {
    const h = harness();
    mockApi(h, blockedCalendarHandler);
    const controller = mount(h);
    await controller.load();
    h.fetchMock.mockClear();
    (h.root.querySelector('[data-action="unblock"]') as HTMLElement).click();
    await tick();
    expect(h.root.textContent).toContain("Unblock this block?");
    expect(h.root.querySelector('[data-action="confirm-unblock"]')).not.toBeNull();
    expect(h.root.querySelector('[data-action="cancel-unblock"]')).not.toBeNull();
    expect(blockCalls(h)).toHaveLength(0);

    (h.root.querySelector('[data-action="cancel-unblock"]') as HTMLElement).click();
    await tick();
    expect(h.root.textContent).not.toContain("Unblock this block?");
    expect(blockCalls(h)).toHaveLength(0);

    (h.root.querySelector('[data-action="unblock"]') as HTMLElement).click();
    await tick();
    (h.root.querySelector('[data-action="confirm-unblock"]') as HTMLElement).click();
    await tick();
    const deleteCall = blockCalls(h).find(([, options]) => options?.method === "DELETE");
    expect(deleteCall).toBeTruthy();
    expect(new URL(String(deleteCall?.[0]), "http://localhost").pathname).toBe("/api/channel-manager/blocks/3");
  });

  it("shows the booking conflict message with the guest name", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/calendar") {
        const from = parsed.searchParams.get("from") || "";
        const to = parsed.searchParams.get("to") || "";
        return jsonResponse(200, calendarPayload(from, to));
      }
      if (parsed.pathname === "/api/channel-manager/ari") {
        return jsonResponse(409, {
          error: "Conflict",
          code: "booking_conflict",
          booking: {
            id: 1,
            guest_name: "Liam Chen",
            check_in_date: "2026-12-18",
            check_out_date: "2026-12-21",
          },
        });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    setValue(h, "#cm-rates-from", "2026-12-18");
    setValue(h, "#cm-rates-to", "2026-12-20");
    setValue(h, "#cm-rates-rate", "240");
    submitForm(h, "rates");
    await tick();
    const banner = h.root.querySelector('[data-form="rates"] .cm-banner-error');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("These dates overlap Liam Chen's stay (Fri 18 Dec to Mon 21 Dec).");
  });

  it("shows the block conflict message", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/calendar") {
        const from = parsed.searchParams.get("from") || "";
        const to = parsed.searchParams.get("to") || "";
        return jsonResponse(200, calendarPayload(from, to));
      }
      if (parsed.pathname === "/api/channel-manager/blocks") {
        return jsonResponse(409, { error: "Conflict", code: "block_conflict" });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    setValue(h, "#cm-block-start", "2026-12-26");
    setValue(h, "#cm-block-end", "2026-12-28");
    submitForm(h, "block");
    await tick();
    const banner = h.root.querySelector('[data-form="block"] .cm-banner-error');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("These dates overlap another block.");
  });

  it("shows the pending sync note after a save", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/calendar") {
        const from = parsed.searchParams.get("from") || "";
        const to = parsed.searchParams.get("to") || "";
        return jsonResponse(200, calendarPayload(from, to));
      }
      if (parsed.pathname === "/api/channel-manager/ari") {
        return jsonResponse(200, { updated_days: 1, sync_pending: true, sync_error: "Channex timed out" });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    setValue(h, "#cm-rates-from", "2026-12-22");
    setValue(h, "#cm-rates-to", "2026-12-28");
    setValue(h, "#cm-rates-rate", "240");
    submitForm(h, "rates");
    await tick();
    expect(h.root.textContent).toContain("Saved");
    const note = h.root.querySelector('[role="status"].cm-sync-note');
    expect(note).not.toBeNull();
    expect(note?.textContent).toContain(
      "Saved here. Channex has not received the change yet and will be retried.",
    );
    expect(note?.textContent).toContain("Channex timed out");
  });

  it("shows the Admin and Frontdesk no-property states", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property({ connection_status: "not_connected" })] });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const admin = mount(h, { role: "admin" });
    await admin.load();
    expect(h.root.textContent).toContain("Connect a property to Channex first");
    expect(h.root.querySelector('a[href="/cm-properties.html"]')).not.toBeNull();
    expect(calendarCalls(h)).toHaveLength(0);
    h.dom.window.close();

    const frontdeskHarness = harness();
    mockApi(frontdeskHarness, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property({ connection_status: "not_connected" })] });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const frontdesk = mount(frontdeskHarness, { role: "frontdesk" });
    await frontdesk.load();
    expect(frontdeskHarness.root.textContent).toContain(
      "No property is connected yet. Ask an Admin to connect one.",
    );
    expect(calendarCalls(frontdeskHarness)).toHaveLength(0);
  });

  it("escapes a guest name that contains markup", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/calendar") {
        const from = parsed.searchParams.get("from") || "";
        const to = parsed.searchParams.get("to") || "";
        const days: any[] = [];
        for (let date = from; date <= to; date = addDays(date, 1)) days.push(day(date));
        days[0] = day(days[0].date, {
          state: "booked",
          availability: 0,
          booking: {
            id: 1,
            guest_name: "<script>alert(1)</script>",
            ota_name: "Trip.com",
            check_in_date: days[0].date,
            check_out_date: addDays(days[0].date, 1),
          },
        });
        return jsonResponse(200, { property: property(), days, bookings: [], blocks: [] });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    expect(h.root.querySelector("script")).toBeNull();
    const tile = h.root.querySelector(".cm-day-booked") as HTMLElement;
    expect(tile.innerHTML).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(tile.textContent).toContain("<script>alert(1)</script>");
  });

  it("keeps the Label input element and focus when the grid reloads", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    const input = h.root.querySelector("#cm-block-label") as HTMLInputElement;
    expect(input).not.toBeNull();
    input.focus();
    input.value = "Owner holiday";
    input.setSelectionRange(2, 5);
    input.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
    await controller.load();
    await tick();
    const after = h.root.querySelector("#cm-block-label");
    expect(after).toBe(input);
    expect(h.dom.window.document.activeElement).toBe(input);
    expect(input.value).toBe("Owner holiday");
    expect(input.selectionStart).toBe(2);
    expect(input.selectionEnd).toBe(5);
  });

  it("shows a status region while loading", async () => {
    const h = harness();
    let resolveFetch: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    h.fetchMock.mockImplementation(() => pending);
    const controller = mount(h);
    const loading = controller.load();
    expect(h.root.querySelector('[role="status"]')).not.toBeNull();
    resolveFetch(jsonResponse(200, { properties: [] }));
    await loading;
  });

  it("shows the error banner and reloads on Retry", async () => {
    const h = harness();
    let fail = true;
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/calendar") {
        if (fail) return jsonResponse(500, { error: "Boom", code: "channex_upstream_error" });
        const from = parsed.searchParams.get("from") || "";
        const to = parsed.searchParams.get("to") || "";
        return jsonResponse(200, calendarPayload(from, to));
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
    expect(h.root.querySelectorAll(".cm-day")).toHaveLength(14);
  });

  it("lists a block with its real dates even when it starts before the window", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/calendar") {
        const from = parsed.searchParams.get("from") || "";
        const to = parsed.searchParams.get("to") || "";
        const days: any[] = [];
        for (let date = from; date <= to; date = addDays(date, 1)) days.push(day(date));
        for (const entry of days) {
          if (entry.date >= "2026-12-15" && entry.date < "2026-12-20") {
            entry.state = "blocked";
            entry.availability = 0;
            entry.block = { id: 5, kind: "maintenance", label: "Works" };
          }
        }
        return jsonResponse(200, {
          property: property(),
          days,
          bookings: [],
          blocks: [{ id: 5, kind: "maintenance", label: "Works", start_date: "2026-12-10", end_date: "2026-12-20" }],
        });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    expect(h.root.textContent).toContain("Thu 10 Dec to Sun 20 Dec (10 nights)");
    const edit = h.root.querySelector('[data-action="edit-block"]') as HTMLElement;
    expect(edit).not.toBeNull();
    edit.click();
    await tick();
    expect((h.root.querySelector("#cm-block-start") as HTMLInputElement).value).toBe("2026-12-10");
    expect((h.root.querySelector("#cm-block-end") as HTMLInputElement).value).toBe("2026-12-20");
  });

  it("keeps typed rates values when the Stop sell switch re-renders the rates form", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    setValue(h, "#cm-rates-rate", "240");
    setValue(h, "#cm-rates-min", "2");
    (h.root.querySelector('[data-action="toggle-stop-sell"]') as HTMLElement).click();
    await tick();
    expect((h.root.querySelector("#cm-rates-rate") as HTMLInputElement).value).toBe("240");
    expect((h.root.querySelector("#cm-rates-min") as HTMLInputElement).value).toBe("2");
    expect(h.root.querySelector('[data-action="toggle-stop-sell"]')?.getAttribute("aria-checked")).toBe("true");
  });

  it("clears saved and sync messages on a new range change", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/calendar") {
        const from = parsed.searchParams.get("from") || "";
        const to = parsed.searchParams.get("to") || "";
        return jsonResponse(200, calendarPayload(from, to));
      }
      if (parsed.pathname === "/api/channel-manager/ari") {
        return jsonResponse(200, { updated_days: 1, sync_pending: true, sync_error: "Channex timed out" });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    setValue(h, "#cm-rates-from", "2026-12-22");
    setValue(h, "#cm-rates-to", "2026-12-28");
    setValue(h, "#cm-rates-rate", "240");
    submitForm(h, "rates");
    await tick();
    expect(h.root.textContent).toContain("Saved");
    expect(h.root.querySelector('[role="status"].cm-sync-note')).not.toBeNull();
    (h.root.querySelector('[data-action="next-range"]') as HTMLElement).click();
    await tick();
    expect(h.root.textContent).not.toContain("Saved here");
    expect(h.root.querySelector('[role="status"].cm-sync-note')).toBeNull();
  });

  it("falls back to the frontdesk wording when the session lookup fails", async () => {
    const h = harness();
    (h.dom.window as any).StayCrewSession = {
      fetchSession: async () => {
        throw new Error("boom");
      },
    };
    h.dom.window.document.body.dataset.role = "channel-manager";
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [] });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h, { role: undefined });
    await controller.load();
    expect(h.root.textContent).toContain("No property is connected yet. Ask an Admin to connect one.");
    expect(h.root.querySelector('a[href="/cm-properties.html"]')).toBeNull();
  });
});
