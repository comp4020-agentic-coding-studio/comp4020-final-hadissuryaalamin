import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";

it("keeps the reply compact, collapses source excerpts and excludes them from follow-up history", async () => {
  const dom = new JSDOM(readFileSync(new URL("../../public/home.html", import.meta.url), "utf8"), {
    url: "http://localhost/home.html", runScripts: "outside-only",
  });
  const logout = dom.window.document.createElement("button");
  logout.id = "logout";
  dom.window.document.body.append(logout);
  const reply = "Notify the Admin. Do not inspect the wallet.";
  const source = { id: 7, source: "Lost and Found SOP", fictional: true, chunk_text: "## Finding an item Do not inspect wallet contents. Notify the Admin promptly." };
  const fetchMock = vi.fn(async (url: string, _init?: { body?: string }) => url === "/api/assistant"
    ? { status: 200, ok: true, json: async () => ({ reply, sources: [source, { ...source, id: 8, source: "<img src=x onerror=alert(1)>", chunk_text: "<script>alert(1)</script>" }] }) }
    : { status: 404, ok: false, json: async () => ({}) });
  Object.assign(dom.window, {
    fetch: fetchMock,
    StayCrew: { icon: () => "", avatar: () => "", tierBadge: () => "", escapeHtml: (text: string) => text, setRole: () => {}, setUser: () => {} },
  });
  try {
    const script = [...dom.window.document.querySelectorAll("script")].find((node) => !node.src)!;
    dom.window.eval(script.textContent!);
    await dom.window.eval("sendMessage('I found a wallet at King01.')");
    const body = dom.window.document.querySelector(".msg.assistant .text")!;
    expect(body.firstChild?.textContent).toBe(reply);
    const details = body.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("View sources (2)");
    details.open = true;
    expect(details.querySelector(".manual-reference")?.textContent).toBe("Lost and Found SOP");
    expect(details.querySelector("blockquote")?.textContent).toBe("Finding an item Do not inspect wallet contents. Notify the Admin promptly.");
    expect(details.querySelector("img, script")).toBeNull();
    await dom.window.eval("sendMessage('What next?')");
    const request = fetchMock.mock.calls.filter(([url]) => url === "/api/assistant")[1][1]!;
    expect(JSON.parse(request.body!).history).toEqual([
      { role: "user", text: "I found a wallet at King01." }, { role: "assistant", text: reply },
    ]);
  } finally { dom.window.close(); }
});
