import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

// public/shell.js is a plain browser script, so it lives outside the vitest
// include globs; this test sits in src/ and runs the script in jsdom.
const shellSource = readFileSync(new URL("../public/shell.js", import.meta.url), "utf8");

function render(body: string) {
  const dom = new JSDOM(`<!doctype html><html><body ${body}><p id="page">page</p></body></html>`, {
    url: "http://localhost/", runScripts: "outside-only",
  });
  dom.window.eval(shellSource);
  const links = [...dom.window.document.querySelectorAll("#shell-nav a")].map((a) => ({
    href: a.getAttribute("href"), text: a.textContent!.trim(), current: a.getAttribute("aria-current"),
  }));
  return { dom, links };
}

describe("shell sidebar scoped to a tool", () => {
  it("shows the stocktake pages and a link back to the hub, not the cleaner pages", () => {
    const { dom, links } = render('data-page="stock" data-tool="stocktake-delivery" data-role="admin"');
    try {
      const hrefs = links.map((l) => l.href);
      expect(hrefs[0]).toBe("/tools.html");
      expect(hrefs).toContain("/stock.html");
      for (const cleanerHref of ["/admin.html", "/cleaners.html", "/properties.html", "/reviews.html", "/home.html", "/cleaner.html"]) {
        expect(hrefs).not.toContain(cleanerHref);
      }
      expect(links.find((l) => l.href === "/stock.html")?.current).toBe("page");
    } finally { dom.window.close(); }
  });

  it("keeps every cleaner-performance entry with unchanged URLs", () => {
    const admin = render('data-page="admin" data-tool="cleaner-performance" data-role="admin"');
    expect(admin.links.map((l) => l.href)).toEqual([
      "/tools.html", "/admin.html", "/cleaners.html", "/properties.html", "/reviews.html", "/home.html",
    ]);
    admin.dom.window.close();
    const cleaner = render('data-page="cleaner" data-tool="cleaner-performance" data-role="cleaner"');
    expect(cleaner.links.map((l) => l.href)).toEqual(["/tools.html", "/cleaner.html", "/home.html"]);
    cleaner.dom.window.close();
  });

  it("shows only the hub entry on the hub page, which has no tool", () => {
    const { dom, links } = render('data-page="tools" data-role="auto"');
    expect(links.map((l) => l.href)).toEqual(["/tools.html"]);
    expect(links[0].current).toBe("page");
    dom.window.close();
  });
});

describe("tools hub page", () => {
  it("draws one card per tool the API returned and nothing else", async () => {
    const html = readFileSync(new URL("../public/tools.html", import.meta.url), "utf8").replace(/<script src="\/shell.js"><\/script>/, "");
    const dom = new JSDOM(html, { url: "http://localhost/tools.html", runScripts: "outside-only" });
    const tools = [
      { slug: "cleaner-performance", name: "Cleaner performance", description: "Rank cleaners.", status: "live", icon: "chart", roles: ["admin"], entry: "/home.html" },
      { slug: "stocktake-delivery", name: "Stocktake and delivery", description: "Count stock.", status: "in-testing", icon: "building", roles: ["admin"], entry: "/stock.html" },
    ];
    Object.assign(dom.window, {
      fetch: vi.fn(async (url: string) => url === "/api/tools"
        ? { status: 200, ok: true, json: async () => ({ tools }) }
        : { status: 404, ok: false, json: async () => ({}) }),
    });
    try {
      dom.window.eval(shellSource);
      const script = [...dom.window.document.querySelectorAll("script")].find((n) => !n.src)!;
      dom.window.eval(script.textContent!);
      await new Promise((r) => setTimeout(r, 0));
      const cards = [...dom.window.document.querySelectorAll(".tool-card")];
      expect(cards).toHaveLength(2);
      expect(cards.map((c) => c.querySelector("h2")!.textContent)).toEqual(["Cleaner performance", "Stocktake and delivery"]);
      expect(cards.map((c) => c.querySelector(".chip")!.textContent)).toEqual(["live", "in-testing"]);
      expect(cards.map((c) => c.querySelector("a.open")!.getAttribute("href"))).toEqual(["/home.html", "/stock.html"]);
      expect(cards[1].querySelector("a.open")!.textContent).toBe("Open Stocktake and delivery");
    } finally { dom.window.close(); }
  });
});
