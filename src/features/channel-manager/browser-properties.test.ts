import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "properties.js"].map((name) =>
  readFileSync(new URL("../../../public/channel-manager/" + name, import.meta.url), "utf8"),
);

const IFRAME_URL =
  "https://staging.channex.io/auth/exchange?oauth_session_key=one-time-secret&app_mode=headless&redirect_to=/channels";

interface Harness {
  dom: JSDOM;
  properties: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
}

let open: Harness | null = null;

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function harness(url = "http://localhost/cm-properties.html"): Harness {
  const dom = new JSDOM(
    '<!doctype html><html><body><main id="cm-properties" class="cm-page"></main></body></html>',
    { url, runScripts: "outside-only" },
  );
  (dom.window as any).StayCrew = {
    icon: (name: string) => '<svg class="icon" data-icon="' + name + '" aria-hidden="true"></svg>',
  };
  for (const source of SOURCES) dom.window.eval(source);
  const fetchMock = vi.fn(async () => jsonResponse(200, {}));
  (dom.window as any).fetch = fetchMock;
  const h = {
    dom,
    properties: (dom.window as any).ChannelManagerProperties,
    root: dom.window.document.getElementById("cm-properties") as HTMLElement,
    fetchMock,
  };
  open = h;
  return h;
}

function property(overrides: Record<string, unknown> = {}) {
  return {
    property_id: 1,
    name: "Harbour View Studio",
    address: "12 Harbour Road",
    currency: "AUD",
    timezone: "Australia/Sydney",
    base_rate: 185,
    default_min_stay: 2,
    check_in_time: "15:00",
    check_out_time: "10:00",
    channex_property_id: "3f9c1a2e-0000-0000-0000-00000000a21e",
    channex_room_type_id: "8b02c3d4-0000-0000-0000-0000000044d1",
    channex_rate_plan_id: "1c7e5f6a-0000-0000-0000-0000000090ab",
    channex_webhook_id: "wh-1",
    connection_status: "connected",
    ari_sync_pending: false,
    last_synced_at: "2026-12-15T08:58:00.000Z",
    last_error: null,
    ...overrides,
  };
}

function notConnected(overrides: Record<string, unknown> = {}) {
  return property({
    property_id: 2,
    name: "Paddington Cottage",
    connection_status: "not_connected",
    channex_property_id: null,
    channex_room_type_id: null,
    channex_rate_plan_id: null,
    channex_webhook_id: null,
    last_synced_at: null,
    ...overrides,
  });
}

function syncError(overrides: Record<string, unknown> = {}) {
  return property({
    property_id: 3,
    name: "Bondi Loft 4",
    connection_status: "sync_error",
    channex_webhook_id: null,
    last_error: "Channex returned 503. Rates and availability are not reaching OTAs. Retry now.",
    ...overrides,
  });
}

function mockApi(h: Harness, handler: (url: string, options?: any) => Response | Promise<Response>) {
  h.fetchMock.mockImplementation(async (url: string, options?: any) => handler(String(url), options));
}

function defaultHandler(url: string) {
  const parsed = new URL(url, "http://localhost");
  if (parsed.pathname === "/api/channel-manager/properties") {
    return jsonResponse(200, { properties: [property(), notConnected(), syncError()] });
  }
  if (parsed.pathname === "/api/channel-manager/properties/1/settings") return jsonResponse(200, {});
  if (parsed.pathname === "/api/channel-manager/properties/2/settings") return jsonResponse(200, {});
  if (parsed.pathname === "/api/channel-manager/properties/1/connect") {
    return jsonResponse(200, { property_id: 1, sync_pending: false });
  }
  if (parsed.pathname === "/api/channel-manager/properties/2/connect") {
    return jsonResponse(200, { property_id: 2, sync_pending: false });
  }
  if (parsed.pathname === "/api/channel-manager/properties/1/resync") {
    return jsonResponse(200, { property_id: 1, sync_pending: false });
  }
  if (parsed.pathname === "/api/channel-manager/properties/3/resync") {
    return jsonResponse(200, { property_id: 3, sync_pending: false });
  }
  if (parsed.pathname === "/api/channel-manager/properties/3/webhook") {
    return jsonResponse(200, { webhook_id: "wh-2" });
  }
  if (parsed.pathname === "/api/channel-manager/properties/1/iframe-token") {
    return jsonResponse(200, { iframe_url: IFRAME_URL });
  }
  return jsonResponse(404, { error: "Not found", code: "not_found" });
}

function mount(h: Harness, options: Record<string, unknown> = {}) {
  return h.properties.mount({
    root: h.root,
    document: h.dom.window.document,
    window: h.dom.window,
    now: () => Date.parse("2026-12-15T09:00:00.000Z"),
    ...options,
  });
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

function card(h: Harness, id: number | string) {
  return h.root.querySelector('[data-property-card="' + id + '"]') as HTMLElement;
}

function button(h: Harness, id: number | string, action: string) {
  const element = card(h, id);
  return element ? (element.querySelector('[data-action="' + action + '"]') as HTMLButtonElement | null) : null;
}

function calls(h: Harness, pathname: string, method?: string) {
  return h.fetchMock.mock.calls.filter((call: any[]) => {
    const [url, options] = call;
    const parsed = new URL(String(url), "http://localhost");
    if (parsed.pathname !== pathname) return false;
    if (method && options?.method !== method) return false;
    return true;
  });
}

function setValue(h: Harness, selector: string, value: string) {
  const el = h.root.querySelector(selector) as HTMLInputElement;
  el.value = value;
}

function submitForm(h: Harness, name: string) {
  const form = h.root.querySelector('[data-form="' + name + '"]') as HTMLFormElement;
  form.dispatchEvent(new h.dom.window.Event("submit", { bubbles: true, cancelable: true }));
}

function openConnect(h: Harness, id: number | string) {
  (button(h, id, "connect") as HTMLElement).click();
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("CM4 properties and OTAs", () => {
  it("renders a card for each connection state with the right badge and buttons", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();

    const connected = card(h, 1);
    expect(connected.textContent).toContain("Connected");
    expect(button(h, 1, "map-otas")).not.toBeNull();
    expect(button(h, 1, "resync")).not.toBeNull();
    expect(button(h, 1, "settings")).not.toBeNull();
    expect(button(h, 1, "register-webhook")).toBeNull();

    const unconnected = card(h, 2);
    expect(unconnected.textContent).toContain("Not connected");
    expect(button(h, 2, "connect")).not.toBeNull();
    expect(button(h, 2, "settings")).not.toBeNull();
    expect(button(h, 2, "map-otas")).toBeNull();

    const failed = card(h, 3);
    expect(failed.textContent).toContain("Sync error");
    expect(button(h, 3, "retry-sync")).not.toBeNull();
    expect(button(h, 3, "resync")).not.toBeNull();
    expect(button(h, 3, "register-webhook")).not.toBeNull();
    expect(button(h, 3, "settings")).not.toBeNull();
    expect(failed.textContent).toContain("Last sync failed 2 min ago: Channex returned 503.");
  });

  it("shortens the Channex ids and names the webhook state", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    expect(card(h, 1).textContent).toContain(
      "Channex property 3f9c...a21e · Room type 8b02...44d1 · Rate plan 1c7e...90ab · Webhook registered",
    );
    expect(card(h, 3).textContent).toContain("Webhook not registered");
    expect(card(h, 2).textContent).toContain("No Channex property linked yet");
    expect(card(h, 2).textContent).toContain("Never synced");
  });

  it("validates the connect dialog in create and link modes", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    openConnect(h, 2);
    await tick();

    const dialog = h.root.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(dialog?.getAttribute("aria-labelledby")).toBe("cm-connect-title");

    setValue(h, "#cm-connect-currency", "au");
    h.fetchMock.mockClear();
    submitForm(h, "connect");
    await tick();
    expect(calls(h, "/api/channel-manager/properties/2/settings", "PUT")).toHaveLength(0);
    const currency = h.root.querySelector("#cm-connect-currency") as HTMLInputElement;
    expect(currency.getAttribute("aria-invalid")).toBe("true");
    expect(currency.getAttribute("aria-describedby")).toBe("cm-connect-currency-error");
    expect(h.root.querySelector("#cm-connect-currency-error")?.textContent).toContain("three capital letters");

    const link = h.root.querySelector("#cm-connect-mode-link") as HTMLInputElement;
    link.checked = true;
    link.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    await tick();
    h.fetchMock.mockClear();
    submitForm(h, "connect");
    await tick();
    expect(calls(h, "/api/channel-manager/properties/2/connect", "POST")).toHaveLength(0);
    const propertyId = h.root.querySelector("#cm-connect-property-id") as HTMLInputElement;
    expect(propertyId.getAttribute("aria-invalid")).toBe("true");
    expect(propertyId.getAttribute("aria-describedby")).toBe("cm-connect-property-id-error");
    expect(h.root.querySelector("#cm-connect-property-id-error")?.textContent).toContain("Channex property ID");
  });

  it("saves settings then connects in create mode", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    openConnect(h, 2);
    await tick();
    setValue(h, "#cm-connect-currency", "AUD");
    setValue(h, "#cm-connect-timezone", "Australia/Sydney");
    setValue(h, "#cm-connect-rate", "185");
    setValue(h, "#cm-connect-min", "2");
    h.fetchMock.mockClear();
    submitForm(h, "connect");
    await tick();

    const put = calls(h, "/api/channel-manager/properties/2/settings", "PUT");
    const post = calls(h, "/api/channel-manager/properties/2/connect", "POST");
    expect(put).toHaveLength(1);
    expect(post).toHaveLength(1);
    expect(JSON.parse(String(put[0][1]?.body))).toEqual({
      currency: "AUD",
      timezone: "Australia/Sydney",
      base_rate: 185,
      default_min_stay: 2,
    });
    expect(JSON.parse(String(post[0][1]?.body))).toEqual({ mode: "create" });
    expect(h.fetchMock.mock.calls.indexOf(put[0])).toBeLessThan(h.fetchMock.mock.calls.indexOf(post[0]));
  });

  it("links existing Channex ids after saving settings", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    openConnect(h, 2);
    await tick();
    const link = h.root.querySelector("#cm-connect-mode-link") as HTMLInputElement;
    link.checked = true;
    link.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    await tick();
    setValue(h, "#cm-connect-property-id", "p-1");
    setValue(h, "#cm-connect-room-type-id", "r-1");
    setValue(h, "#cm-connect-rate-plan-id", "rp-1");
    h.fetchMock.mockClear();
    submitForm(h, "connect");
    await tick();

    const put = calls(h, "/api/channel-manager/properties/2/settings", "PUT");
    const post = calls(h, "/api/channel-manager/properties/2/connect", "POST");
    expect(put).toHaveLength(1);
    expect(JSON.parse(String(put[0][1]?.body))).toEqual({
      currency: "AUD",
      timezone: "Australia/Sydney",
      base_rate: 185,
      default_min_stay: 2,
    });
    expect(JSON.parse(String(post[0][1]?.body))).toEqual({
      mode: "link",
      channex_property_id: "p-1",
      channex_room_type_id: "r-1",
      channex_rate_plan_id: "rp-1",
    });
  });

  it("includes the callback URL only on https", async () => {
    const secure = harness("https://staycrew.example/cm-properties.html");
    mockApi(secure, defaultHandler);
    const secureController = mount(secure);
    await secureController.load();
    openConnect(secure, 2);
    await tick();
    submitForm(secure, "connect");
    await tick();
    const securePost = calls(secure, "/api/channel-manager/properties/2/connect", "POST");
    expect(JSON.parse(String(securePost[0][1]?.body))).toEqual({
      mode: "create",
      callback_url: "https://staycrew.example/api/webhooks/channex",
    });
    expect(button(secure, 3, "register-webhook")?.disabled).toBe(false);
    secure.dom.window.close();

    const plain = harness();
    mockApi(plain, defaultHandler);
    const plainController = mount(plain);
    await plainController.load();
    openConnect(plain, 2);
    await tick();
    submitForm(plain, "connect");
    await tick();
    const plainPost = calls(plain, "/api/channel-manager/properties/2/connect", "POST");
    expect(JSON.parse(String(plainPost[0][1]?.body))).toEqual({ mode: "create" });
    expect(button(plain, 3, "register-webhook")?.disabled).toBe(true);
    expect(card(plain, 3).textContent).toContain("Webhook registration needs an https address");
  });

  it("shows the already-connected message from the api helper", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [notConnected()] });
      }
      if (parsed.pathname === "/api/channel-manager/properties/2/settings") return jsonResponse(200, {});
      if (parsed.pathname === "/api/channel-manager/properties/2/connect") {
        return jsonResponse(409, { error: "Conflict", code: "already_connected" });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    openConnect(h, 2);
    await tick();
    submitForm(h, "connect");
    await tick();
    expect(h.root.querySelector("[data-dialog-box]")?.textContent).toContain(
      "That Channex property is already connected.",
    );
  });

  it("saves settings with PUT only in settings mode", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    (button(h, 1, "settings") as HTMLElement).click();
    await tick();
    expect(h.root.querySelector("#cm-connect-title")?.textContent).toBe("Settings");
    expect(h.root.querySelector('input[name="connect-mode"]')).toBeNull();
    expect(h.root.querySelector("#cm-connect-submit")?.textContent).toContain("Save settings");
    setValue(h, "#cm-connect-rate", "240");
    h.fetchMock.mockClear();
    submitForm(h, "connect");
    await tick();
    const put = calls(h, "/api/channel-manager/properties/1/settings", "PUT");
    expect(put).toHaveLength(1);
    expect(JSON.parse(String(put[0][1]?.body))).toEqual({
      currency: "AUD",
      timezone: "Australia/Sydney",
      base_rate: 240,
      default_min_stay: 2,
    });
    expect(calls(h, "/api/channel-manager/properties/1/connect", "POST")).toHaveLength(0);
  });

  it("moves focus into the dialog, traps Tab, closes on Escape and returns focus", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    const connectButton = button(h, 2, "connect") as HTMLButtonElement;
    connectButton.focus();
    connectButton.click();
    await tick();

    const dialog = h.root.querySelector("[data-dialog-box]") as HTMLElement;
    expect(dialog.contains(h.dom.window.document.activeElement)).toBe(true);
    expect(h.dom.window.document.activeElement?.id).toBe("cm-connect-currency");

    const focusable = Array.from(
      dialog.querySelectorAll('button, input, select, textarea, [href]'),
    ).filter((element: any) => !element.disabled);
    const first = focusable[0] as HTMLElement;
    const last = focusable[focusable.length - 1] as HTMLElement;
    last.focus();
    last.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(h.dom.window.document.activeElement).toBe(first);
    first.dispatchEvent(
      new h.dom.window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
    );
    expect(h.dom.window.document.activeElement).toBe(last);

    last.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick();
    expect(h.root.querySelector("[data-dialog-box]")).toBeNull();
    expect(h.dom.window.document.activeElement).toBe(button(h, 2, "connect"));
  });

  it("shows the OTA panel loading and ready states without leaking the token", async () => {
    const h = harness();
    let resolveToken: (value: Response) => void = () => {};
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/properties/1/iframe-token") {
        return new Promise<Response>((resolve) => {
          resolveToken = resolve;
        });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    (button(h, 1, "map-otas") as HTMLElement).click();
    await tick();
    expect(h.root.textContent).toContain("Requesting a one-time token from Channex...");
    expect(button(h, 1, "map-otas")?.disabled).toBe(true);

    resolveToken(jsonResponse(200, { iframe_url: IFRAME_URL }));
    await tick();
    const iframe = h.root.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute("src")).toBe(IFRAME_URL);
    expect(iframe.getAttribute("sandbox")).toBe("allow-forms allow-scripts allow-same-origin allow-popups");
    expect(iframe.getAttribute("title")).toBe("Channex channel mapping for Harbour View Studio");
    expect(h.root.textContent).toContain("One-time token ready");
    expect(h.root.textContent).not.toContain(IFRAME_URL);
    expect(h.root.textContent).not.toContain("oauth_session_key");
  });

  it("shows the OTA error state and requests a new token on Retry", async () => {
    const h = harness();
    let tokenCalls = 0;
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/properties/1/iframe-token") {
        tokenCalls += 1;
        if (tokenCalls === 1) return jsonResponse(502, { error: "Upstream", code: "channex_upstream_error" });
        return jsonResponse(200, { iframe_url: IFRAME_URL });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    (button(h, 1, "map-otas") as HTMLElement).click();
    await tick();
    expect(h.root.textContent).toContain("Could not load Channex");
    expect(h.root.textContent).toContain("Channex did not answer. Your property settings are safe. Try again.");

    (h.root.querySelector('[data-action="ota-retry"]') as HTMLElement).click();
    await tick();
    expect(tokenCalls).toBe(2);
    expect(h.root.querySelector("iframe")).not.toBeNull();
  });

  it("shows the not-configured info banner in the OTA panel", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/properties/1/iframe-token") {
        return jsonResponse(503, { error: "Unavailable", code: "channex_unconfigured" });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    (button(h, 1, "map-otas") as HTMLElement).click();
    await tick();
    expect(h.root.textContent).toContain("Channex is not configured on the server.");
    expect(h.root.querySelector("iframe")).toBeNull();
  });

  it("disables the running resync button and shows the pending sync note", async () => {
    const h = harness();
    let resolveResync: (value: Response) => void = () => {};
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/properties/1/resync") {
        return new Promise<Response>((resolve) => {
          resolveResync = resolve;
        });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    (button(h, 1, "resync") as HTMLElement).click();
    await tick();
    const running = button(h, 1, "resync") as HTMLButtonElement;
    expect(running.disabled).toBe(true);
    expect(running.querySelector('[role="status"]')?.textContent).toContain("Resyncing...");

    resolveResync(jsonResponse(200, { property_id: 1, sync_pending: true }));
    await tick();
    const note = h.root.querySelector('[role="status"].cm-sync-note');
    expect(note).not.toBeNull();
    expect(note?.textContent).toContain(
      "Saved here. Channex has not received the change yet and will be retried.",
    );
  });

  it("keeps the focused dialog input while the list reloads", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    openConnect(h, 2);
    await tick();
    const input = h.root.querySelector("#cm-connect-currency") as HTMLInputElement;
    input.focus();
    input.value = "NZD";
    input.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
    await controller.load();
    await tick();
    const after = h.root.querySelector("#cm-connect-currency");
    expect(after).toBe(input);
    expect(h.dom.window.document.activeElement).toBe(input);
    expect(input.value).toBe("NZD");
  });

  it("renders the iframe only for an https url", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property()] });
      }
      if (parsed.pathname === "/api/channel-manager/properties/1/iframe-token") {
        return jsonResponse(200, { iframe_url: "https://staging.channex.io/auth" });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    (button(h, 1, "map-otas") as HTMLElement).click();
    await tick();
    const iframe = h.root.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute("src")).toBe("https://staging.channex.io/auth");
  });

  it("refuses iframe urls that are not https", async () => {
    const badUrls = ["http://staging.channex.io/auth", "javascript:alert(1)", "data:text/html,<b>x</b>", "not a url", ""];
    for (const bad of badUrls) {
      const h = harness();
      mockApi(h, (url) => {
        const parsed = new URL(url, "http://localhost");
        if (parsed.pathname === "/api/channel-manager/properties") {
          return jsonResponse(200, { properties: [property()] });
        }
        if (parsed.pathname === "/api/channel-manager/properties/1/iframe-token") {
          return jsonResponse(200, { iframe_url: bad });
        }
        return jsonResponse(404, { error: "Not found", code: "not_found" });
      });
      const controller = mount(h);
      await controller.load();
      (button(h, 1, "map-otas") as HTMLElement).click();
      await tick();
      expect(h.root.querySelector("iframe")).toBeNull();
      expect(h.root.textContent).toContain("Could not load Channex");
      h.dom.window.close();
    }
  });

  it("uses the property currency for the base rate label and follows the typed currency on the next render", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname === "/api/channel-manager/properties") {
        return jsonResponse(200, { properties: [property({ currency: "NZD" }), notConnected({ currency: "NZD" })] });
      }
      return jsonResponse(404, { error: "Not found", code: "not_found" });
    });
    const controller = mount(h);
    await controller.load();
    openConnect(h, 2);
    await tick();
    expect(h.root.textContent).toContain("Base nightly rate (NZD)");
    const currencyInput = h.root.querySelector("#cm-connect-currency") as HTMLInputElement;
    currencyInput.value = "EUR";
    currencyInput.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
    expect(h.root.textContent).toContain("Base nightly rate (NZD)");
    const link = h.root.querySelector("#cm-connect-mode-link") as HTMLInputElement;
    link.checked = true;
    link.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    await tick();
    const create = h.root.querySelector("#cm-connect-mode-create") as HTMLInputElement;
    create.checked = true;
    create.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    await tick();
    expect(h.root.textContent).toContain("Base nightly rate (EUR)");
  });

  it("moves focus to the first action button of the property card after a connect save", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    openConnect(h, 2);
    await tick();
    setValue(h, "#cm-connect-currency", "AUD");
    setValue(h, "#cm-connect-timezone", "Australia/Sydney");
    setValue(h, "#cm-connect-rate", "185");
    setValue(h, "#cm-connect-min", "2");
    submitForm(h, "connect");
    await tick();
    expect(h.root.querySelector("[data-dialog-box]")).toBeNull();
    const target = card(h, 2).querySelector("button[data-action]");
    expect(target).not.toBeNull();
    expect(h.dom.window.document.activeElement).toBe(target);
  });

  it("moves focus to the first action button of the property card after a settings save", async () => {
    const h = harness();
    mockApi(h, defaultHandler);
    const controller = mount(h);
    await controller.load();
    (button(h, 1, "settings") as HTMLElement).click();
    await tick();
    submitForm(h, "connect");
    await tick();
    expect(h.root.querySelector("[data-dialog-box]")).toBeNull();
    const target = card(h, 1).querySelector("button[data-action]");
    expect(target).not.toBeNull();
    expect(h.dom.window.document.activeElement).toBe(target);
  });
});
