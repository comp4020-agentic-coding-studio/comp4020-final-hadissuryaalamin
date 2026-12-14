import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "images.js"].map((name) =>
  readFileSync(new URL("../../../public/stocktake/" + name, import.meta.url), "utf8"),
);
const SHELL = readFileSync(new URL("../../../public/shell.js", import.meta.url), "utf8");

interface Harness {
  dom: JSDOM;
  api: any;
  components: any;
  images: any;
}

let open: Harness | null = null;

function harness(bodyRole = ""): Harness {
  const dom = new JSDOM(
    `<!doctype html><html><body data-role="${bodyRole}"><button id="trigger" type="button">Open</button></body></html>`,
    { url: "http://localhost/stocktake-count.html", runScripts: "outside-only" },
  );
  for (const source of SOURCES) dom.window.eval(source);
  dom.window.eval(SHELL);
  const h = {
    dom,
    api: (dom.window as any).StocktakeApi,
    components: (dom.window as any).StocktakeComponents,
    images: (dom.window as any).StocktakeImages,
  };
  open = h;
  return h;
}

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function fakeRefreshEnv() {
  const listeners: Record<string, Array<() => void>> = {};
  const add = (key: string) => (_type: string, fn: () => void) => {
    (listeners[key] ??= []).push(fn);
  };
  const remove = (key: string) => (_type: string, fn: () => void) => {
    listeners[key] = (listeners[key] ?? []).filter((item) => item !== fn);
  };
  const doc = {
    visibilityState: "visible",
    addEventListener: add("doc:visibilitychange"),
    removeEventListener: remove("doc:visibilitychange"),
  };
  const win = {
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    addEventListener: add("win:focus"),
    removeEventListener: remove("win:focus"),
  };
  const fire = (key: string) => (listeners[key] ?? []).forEach((fn) => fn());
  return { doc, win, fire };
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
  vi.useRealTimers();
});

describe("API helper", () => {
  it("sends same-origin JSON and returns the parsed body", async () => {
    const { dom, api } = harness();
    const fetchMock = vi.fn(async () => jsonResponse(200, { ok: true }));
    (dom.window as any).fetch = fetchMock;

    expect(await api.request("/api/stocktake/today")).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/stocktake/today",
      expect.objectContaining({ credentials: "same-origin", method: "GET" }),
    );

    await api.request("/api/stocktake/counts/1/lines/2", { method: "PUT", body: { shelf: 0 } });
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/stocktake/counts/1/lines/2",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ shelf: 0 }),
        headers: expect.objectContaining({ "content-type": "application/json" }),
      }),
    );
  });

  it("keeps the status, code and details of a failed request", async () => {
    const { dom, api } = harness();
    (dom.window as any).fetch = async () =>
      jsonResponse(409, {
        error: "Request replaced",
        code: "request_replaced",
        details: { latest_request_id: 12 },
      });

    const error = await api
      .request("/api/stocktake/requests/3/approve", { method: "POST", body: {} })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(api.StocktakeApiError);
    expect(error.status).toBe(409);
    expect(error.code).toBe("request_replaced");
    expect(error.details).toEqual({ latest_request_id: 12 });
    expect(api.messageFor(error)).toBe("A newer count replaced this request.");
    expect(api.messageFor({ code: "unknown_code" })).toBe("Something went wrong. Try again.");
  });

  it("marks a pending action and restores the control after a failure", async () => {
    const { dom, api } = harness();
    const button = dom.window.document.getElementById("trigger") as HTMLButtonElement;
    const action = vi.fn(async () => {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute("aria-busy")).toBe("true");
      throw new Error("boom");
    });

    await expect(api.pending(button, action)).rejects.toThrow("boom");
    expect(button.disabled).toBe(false);
    expect(button.hasAttribute("aria-busy")).toBe(false);
  });

  it("refreshes every 30 seconds while visible, pauses when hidden and resumes on focus", () => {
    vi.useFakeTimers();
    const { api } = harness();
    const action = vi.fn();
    const env = fakeRefreshEnv();
    const handle = api.refresh(action, { document: env.doc, window: env.win, interval: 30000 });

    vi.advanceTimersByTime(30000);
    expect(action).toHaveBeenCalledTimes(1);

    env.doc.visibilityState = "hidden";
    env.fire("doc:visibilitychange");
    vi.advanceTimersByTime(90000);
    expect(action).toHaveBeenCalledTimes(1);

    env.doc.visibilityState = "visible";
    env.fire("doc:visibilitychange");
    expect(action).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30000);
    expect(action).toHaveBeenCalledTimes(3);

    env.fire("win:focus");
    expect(action).toHaveBeenCalledTimes(4);

    handle.destroy();
    vi.advanceTimersByTime(60000);
    expect(action).toHaveBeenCalledTimes(4);
  });
});

describe("shared components", () => {
  it("escapes quotes as well as angle brackets", () => {
    const { dom, components } = harness();
    expect(components.escape('14" Mop')).toBe("14\u0026quot; Mop");
    expect(components.escape("Bob's mop")).toBe("Bob\u0026#39;s mop");
    expect((dom.window as any).StayCrew.escapeHtml('14" Mop')).toBe("14\u0026quot; Mop");
    expect((dom.window as any).StayCrew.escapeHtml("Bob's mop")).toBe("Bob\u0026#39;s mop");
  });

  it("labels known statuses and escapes hostile text", () => {
    const { components } = harness();
    expect(components.statusBadge("pending")).toContain(">Pending<");
    expect(components.statusBadge("no_supplier")).toContain(">No supplier<");

    const hostile = components.statusBadge('<img src=x onerror="alert(1)">');
    expect(hostile).not.toContain("<img");
    expect(hostile).toContain("&lt;img");
  });

  it("renders item identity with a lazy photo or an accessible placeholder", () => {
    const { components } = harness();
    const withPhoto = components.itemIdentity({
      name: "Bath towel",
      count_unit: "each",
      category: "Linen",
      image_id: 7,
    });
    expect(withPhoto).toContain('src="/api/stocktake/images/7"');
    expect(withPhoto).toContain('loading="lazy"');
    expect(withPhoto).toContain("Bath towel");

    const placeholder = components.itemIdentity({ name: "<script>alert(1)</script>", count_unit: "each" });
    expect(placeholder).toContain('aria-label="No photo"');
    expect(placeholder).not.toContain("<script>");
    expect(placeholder).toContain("&lt;script&gt;");
  });

  it("labels the quantity preview and its progress", () => {
    const { components } = harness();
    const html = components.quantityPreview({
      on_hand: 5,
      incoming: 2,
      effective_par: 10,
      preview_order: 3,
    });
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-label="Stock against PAR"');
    expect(html).toContain('aria-valuenow="5"');
    expect(html).toContain('aria-valuemax="10"');
    expect(html).toContain("To order");
    expect(html).toContain(">3<");
  });

  it("keeps blank quantities blank and accepts an explicit zero", () => {
    const { components } = harness();
    const blank = components.stepper({ id: "shelf", label: "Shelf", value: null });
    expect(blank).toContain('inputmode="numeric"');
    expect(blank).toContain('value=""');
    expect(blank).toContain('for="shelf"');
    expect(blank).toContain('aria-label="Decrease Shelf"');
    expect(blank).toContain('aria-label="Increase Shelf"');

    expect(components.stepper({ id: "storage", label: "Storage", value: 0 })).toContain('value="0"');
  });

  it("renders a labelled switch and text-based save states", () => {
    const { components } = harness();
    const toggle = components.switchControl({ id: "high-to", label: "High TO for every item", checked: true });
    expect(toggle).toContain('role="switch"');
    expect(toggle).toContain("checked");
    expect(toggle).toContain("High TO for every item");

    expect(components.saveStatus("saving")).toContain("Saving");
    expect(components.saveStatus("saved")).toContain("Saved");
    expect(components.saveStatus("saved")).toContain("status ok");
    expect(components.saveStatus("unsaved")).toContain("Not saved");
    expect(components.saveStatus("unsaved")).toContain("status error");
    expect(components.saveStatus("saved")).toContain('role="status"');
  });

  it("opens an accessible dialog, traps focus, closes on Escape and returns focus", () => {
    const { dom, components } = harness();
    const document = dom.window.document;
    const trigger = document.getElementById("trigger") as HTMLButtonElement;
    trigger.focus();

    const dialog = components.dialog({
      title: "Drop this item?",
      body: "<p>Give a reason.</p>",
      actions: [{ label: "Cancel" }, { label: "Drop item", primary: true }],
    });
    dialog.open();
    const element = dialog.element;
    expect(element.getAttribute("role")).toBe("dialog");
    expect(element.getAttribute("aria-modal")).toBe("true");
    const labelledBy = element.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy as string)?.textContent).toBe("Drop this item?");
    expect(element.contains(document.activeElement)).toBe(true);

    const focusables = element.querySelectorAll("button, input, [href]");
    const last = focusables[focusables.length - 1] as HTMLElement;
    last.focus();
    element.dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(focusables[0]);

    element.dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(dialog.element.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("gives the photo viewer an accessible name and alt text", () => {
    const { components } = harness();
    const viewer = components.photoViewer({
      title: "Right shelf photo",
      src: "/api/stocktake/images/9",
      alt: "Right shelf with folded towels",
    });
    expect(viewer.element.getAttribute("role")).toBe("dialog");
    expect(viewer.element.querySelector("img")?.getAttribute("alt")).toBe(
      "Right shelf with folded towels",
    );
    expect(viewer.element.textContent).toContain("Right shelf photo");
  });
});

describe("image conversion", () => {
  it("scales the longest edge without upscaling", () => {
    const { images } = harness();
    expect(images.targetSize(3200, 2400, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(images.targetSize(1200, 2400, 1600)).toEqual({ width: 800, height: 1600 });
    expect(images.targetSize(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(images.targetSize(0, 0, 1600)).toEqual({ width: 0, height: 0 });
  });

  it("uses 1,600 px for count and evidence photos and 640 px for item photos", () => {
    const { images } = harness();
    expect(images.maxEdgeFor("count")).toBe(1600);
    expect(images.maxEdgeFor("evidence")).toBe(1600);
    expect(images.maxEdgeFor("item")).toBe(640);
    expect(images.maxEdgeFor("unknown")).toBe(1600);
  });
});

describe("shared shell", () => {
  it("signs out once from the shared chrome", () => {
    const { dom } = harness();
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    (dom.window as any).fetch = fetchMock;

    (dom.window.document.getElementById("logout") as HTMLButtonElement).click();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/logout", { method: "POST" });
  });

  it("links Admin into Stocktake", () => {
    const { dom } = harness("admin");
    const hrefs = Array.from(dom.window.document.querySelectorAll("#shell-nav a")).map((link) =>
      link.getAttribute("href"),
    );
    expect(hrefs).toContain("/stocktake-catalogue.html");
  });

  it("uses checklist and basket icons for Count and Orders", () => {
    const { dom } = harness("storekeeper");
    const links = Array.from(dom.window.document.querySelectorAll("#shell-nav a"));
    const svgFor = (href: string) =>
      links.find((link) => link.getAttribute("href") === href)?.querySelector("svg")?.innerHTML ?? "";
    expect(svgFor("/stocktake-count.html")).toContain("M9 4V3h6v1");
    expect(svgFor("/stocktake-orders.html")).toContain("M4 9h16");
  });
});

describe("page scripts", () => {
  it("loads images.js before the modules that resize photos", () => {
    for (const [page, module] of [
      ["stocktake-catalogue.html", "item-editor.js"],
      ["stocktake-orders.html", "purchasing.js"],
    ]) {
      const html = readFileSync(new URL("../../../public/" + page, import.meta.url), "utf8");
      const images = html.indexOf("/stocktake/images.js");
      expect(images).toBeGreaterThan(-1);
      expect(images).toBeLessThan(html.indexOf("/stocktake/" + module));
    }
  });
});
