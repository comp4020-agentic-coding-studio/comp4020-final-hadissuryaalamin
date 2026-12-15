import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SHELL = readFileSync(new URL("../../../public/shell.js", import.meta.url), "utf8");
const API_SOURCE = readFileSync(new URL("../../../public/channel-manager/api.js", import.meta.url), "utf8");
const COMPONENTS_SOURCE = readFileSync(new URL("../../../public/channel-manager/components.js", import.meta.url), "utf8");

const REGISTRY_ICONS = [
  "bed",
  "calendar",
  "channels",
  "sync",
  "alert",
  "close",
  "ban",
  "search",
  "chevron-down",
  "back",
  "mail",
  "phone",
  "moon",
  "edit",
  "tag",
  "key",
];

const STATUS_KINDS = [
  "confirmed",
  "modified",
  "cancelled",
  "conflict",
  "open",
  "booked",
  "blocked",
  "stop_sell",
  "connected",
  "not_connected",
  "sync_error",
  "needs_mapping",
  "active",
  "acknowledged",
];

const STATUS_WORDS: Record<string, string> = {
  confirmed: "Confirmed",
  modified: "Modified",
  cancelled: "Cancelled",
  conflict: "Conflict",
  open: "Open",
  booked: "Booked",
  blocked: "Blocked",
  stop_sell: "Stop sell",
  connected: "Connected",
  not_connected: "Not connected",
  sync_error: "Sync error",
  needs_mapping: "Needs mapping",
  active: "Active",
  acknowledged: "Acknowledged",
};

const API_ERROR_CODES = [
  "invalid_input",
  "property_not_found",
  "booking_not_found",
  "block_not_found",
  "booking_conflict",
  "block_conflict",
  "name_taken",
  "already_connected",
  "property_not_connected",
  "channex_upstream_error",
  "channel_manager_unavailable",
  "channex_unconfigured",
];

interface Harness {
  dom: JSDOM;
  stayCrew: any;
  api: any;
  components: any;
}

let open: Harness | null = null;

function harness(bodyRole = "admin"): Harness {
  const dom = new JSDOM(
    `<!doctype html><html><body data-role="${bodyRole}"></body></html>`,
    { url: "http://localhost/cm-bookings.html", runScripts: "outside-only" },
  );
  dom.window.eval(API_SOURCE);
  dom.window.eval(SHELL);
  dom.window.eval(COMPONENTS_SOURCE);
  const h = {
    dom,
    stayCrew: (dom.window as any).StayCrew,
    api: (dom.window as any).ChannelManagerApi,
    components: (dom.window as any).ChannelManagerComponents,
  };
  open = h;
  return h;
}

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function navLinks(dom: JSDOM, selector: string) {
  return Array.from(dom.window.document.querySelectorAll(selector + " a"));
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("shared shell navigation", () => {
  it("renders the frontdesk navigation with exactly Bookings and Calendar and their icons", () => {
    const { dom } = harness("frontdesk");
    const links = navLinks(dom, "#shell-nav");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/cm-bookings.html", "/cm-calendar.html"]);
    expect(links.map((link) => link.textContent)).toEqual(["Bookings", "Calendar"]);
    const svgFor = (href: string) =>
      links.find((link) => link.getAttribute("href") === href)?.querySelector("svg")?.innerHTML ?? "";
    expect(svgFor("/cm-bookings.html")).toContain("M3 19V5");
    expect(svgFor("/cm-calendar.html")).toContain("M8 3v4");
  });

  it("renders the admin channel-manager navigation with the five items in order", () => {
    const { dom } = harness("channel-manager");
    const links = navLinks(dom, "#shell-nav");
    expect(links.map((link) => link.textContent)).toEqual([
      "Bookings",
      "Calendar",
      "Properties & OTAs",
      "Accounts",
      "Administration",
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/cm-bookings.html",
      "/cm-calendar.html",
      "/cm-properties.html",
      "/cm-accounts.html",
      "/admin.html",
    ]);
    // On a phone the Admin tab bar shows the first four items.
    const mobile = navLinks(dom, ".mobile-nav");
    expect(mobile.map((link) => link.textContent)).toEqual(["Bookings", "Calendar", "Properties & OTAs", "Accounts"]);
  });

  it("adds the top-level Channels entry after Stocktake for Admin", () => {
    const { dom } = harness("admin");
    const links = navLinks(dom, "#shell-nav");
    const last = links[links.length - 1];
    expect(last.textContent).toBe("Channels");
    expect(last.getAttribute("href")).toBe("/cm-bookings.html");
    expect(last.querySelector("svg")?.innerHTML ?? "").toContain("M10.2 10.4");
  });

  it("renders every registry icon as an svg with class icon and stroke markup", () => {
    const { stayCrew } = harness();
    for (const name of REGISTRY_ICONS) {
      const svg = stayCrew.icon(name);
      expect(svg).toContain('class="icon');
      expect(svg).toContain('stroke="currentColor"');
      expect(svg).toContain('viewBox="0 0 24 24"');
    }
  });
});

describe("ChannelManagerApi", () => {
  it("maps every error code to a plain-English message", () => {
    const { api } = harness();
    for (const code of API_ERROR_CODES) {
      const message = api.messageFor({ code });
      expect(typeof message).toBe("string");
      expect(message.length).toBeGreaterThan(0);
      expect(message).not.toBe("Something went wrong. Try again.");
    }
    expect(api.messageFor({ code: "unknown_code" })).toBe("Something went wrong. Try again.");
  });

  it("builds query strings for get", async () => {
    const { dom, api } = harness();
    const fetchMock = vi.fn(async () => jsonResponse(200, { ok: true }));
    (dom.window as any).fetch = fetchMock;

    await api.get("/api/channel-manager/bookings", { propertyId: 3, status: "confirmed" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/channel-manager/bookings?propertyId=3&status=confirmed",
      expect.objectContaining({ credentials: "same-origin", method: "GET" }),
    );
  });
});

describe("ChannelManagerComponents", () => {
  it("escapes dynamic values", () => {
    const { components } = harness();
    const html = components.escape('<b>&"\'</b>');
    expect(html).toContain("&lt;b&gt;");
    expect(html).toContain("&amp;");
    expect(html).toContain("&quot;");
    expect(html).toContain("&#39;");
  });

  it("renders every status badge with an svg and a word", () => {
    const { components } = harness();
    for (const kind of STATUS_KINDS) {
      const html = components.statusBadge(kind);
      expect(html).toContain("<svg");
      expect(html).toContain(STATUS_WORDS[kind]);
    }
  });

  it("renders ota badges as plain text pills without icons", () => {
    const { components } = harness();
    const html = components.otaBadge("Booking.com");
    expect(html).toContain('<span class="pill cm-ota">Booking.com</span>');
    expect(html).not.toContain("<svg");
  });

  it("gives the error banner retry button data-action=retry", () => {
    const { components } = harness();
    const html = components.errorBanner("Sync failed", "Retry");
    expect(html).toContain('data-action="retry"');
    expect(html).toContain("Retry");
  });

  it("exposes loading with role=status on the wrapper", () => {
    const { components } = harness();
    const html = components.loading("Loading…");
    expect(html).toContain('role="status"');
  });

  it("formats money, dates and nights", () => {
    const { components } = harness();
    expect(components.money(585, "AUD")).toBe("AUD 585.00");
    expect(components.dateLabel("2026-12-18")).toBe("Fri 18 Dec");
    expect(components.nights(3)).toBe("3 nights");
    expect(components.dateRange("2026-12-18", "2026-12-21")).toBe("Fri 18 Dec – Mon 21 Dec");
  });
});
