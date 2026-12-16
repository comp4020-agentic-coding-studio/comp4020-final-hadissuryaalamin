import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SOURCES = ["api.js", "components.js", "accounts.js"].map((name) =>
  readFileSync(new URL("../../../public/channel-manager/" + name, import.meta.url), "utf8"),
);

interface Harness {
  dom: JSDOM;
  accounts: any;
  root: HTMLElement;
  fetchMock: ReturnType<typeof vi.fn>;
}

let open: Harness | null = null;

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

function harness(): Harness {
  const dom = new JSDOM(
    '<!doctype html><html><body><main id="cm-accounts" class="cm-page"></main></body></html>',
    { url: "http://localhost/cm-accounts.html", runScripts: "outside-only" },
  );
  (dom.window as any).StayCrew = {
    icon: (name: string) => '<svg class="icon" data-icon="' + name + '" aria-hidden="true"></svg>',
  };
  for (const source of SOURCES) dom.window.eval(source);
  const fetchMock = vi.fn(async () => jsonResponse(200, {}));
  (dom.window as any).fetch = fetchMock;
  const h = {
    dom,
    accounts: (dom.window as any).ChannelManagerAccounts,
    root: dom.window.document.getElementById("cm-accounts") as HTMLElement,
    fetchMock,
  };
  open = h;
  return h;
}

function account(userId: number, username: string) {
  return { user_id: userId, username, role: "frontdesk" };
}

function mockApi(h: Harness, handler: (url: string, options?: any) => Response | Promise<Response>) {
  h.fetchMock.mockImplementation(async (url: string, options?: any) => handler(String(url), options));
}

function mount(h: Harness) {
  return h.accounts.mount({
    root: h.root,
    document: h.dom.window.document,
    window: h.dom.window,
  });
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

function setValue(h: Harness, selector: string, value: string) {
  const el = h.root.querySelector(selector) as HTMLInputElement;
  el.value = value;
}

function submitForm(h: Harness) {
  const form = h.root.querySelector('[data-form="account"]') as HTMLFormElement;
  form.dispatchEvent(new h.dom.window.Event("submit", { bubbles: true, cancelable: true }));
}

function accountCalls(h: Harness, method?: string) {
  return h.fetchMock.mock.calls.filter((call: any[]) => {
    const [url, options] = call;
    const parsed = new URL(String(url), "http://localhost");
    if (parsed.pathname !== "/api/channel-manager/accounts") return false;
    if (method && options?.method !== method) return false;
    return true;
  });
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("CM5 frontdesk accounts", () => {
  it("lists the frontdesk accounts with initials, role and status", async () => {
    const h = harness();
    mockApi(h, () =>
      jsonResponse(200, { accounts: [account(1, "fd-sydney"), account(2, "fd-nightshift")] }),
    );
    const controller = mount(h);
    await controller.load();
    const rows = h.root.querySelectorAll(".cm-accounts-table tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("fd-sydney");
    expect(rows[0].querySelector(".cm-avatar")?.textContent).toBe("FS");
    expect(rows[0].textContent).toContain("Frontdesk");
    expect(rows[0].textContent).toContain("Active");
    expect(rows[1].textContent).toContain("fd-nightshift");
    expect(rows[1].querySelector(".cm-avatar")?.textContent).toBe("FN");
  });

  it("shows the empty state", async () => {
    const h = harness();
    mockApi(h, () => jsonResponse(200, { accounts: [] }));
    const controller = mount(h);
    await controller.load();
    expect(h.root.textContent).toContain("No Frontdesk accounts yet");
  });

  it("creates an account, clears the password and reloads the list", async () => {
    const h = harness();
    let accounts = [account(1, "fd-sydney")];
    mockApi(h, (url, options) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname !== "/api/channel-manager/accounts") {
        return jsonResponse(404, { error: "Not found", code: "not_found" });
      }
      if (options?.method === "POST") {
        const body = JSON.parse(String(options.body));
        accounts = [...accounts, account(3, body.username)];
        return jsonResponse(201, account(3, body.username));
      }
      return jsonResponse(200, { accounts });
    });
    const controller = mount(h);
    await controller.load();
    setValue(h, "#cm-account-username", "fd-new");
    setValue(h, "#cm-account-password", "secret");
    h.fetchMock.mockClear();
    submitForm(h);
    await tick();

    const post = accountCalls(h, "POST");
    expect(post).toHaveLength(1);
    expect(JSON.parse(String(post[0][1]?.body))).toEqual({ username: "fd-new", password: "secret" });
    expect((h.root.querySelector("#cm-account-password") as HTMLInputElement).value).toBe("");
    expect(h.root.innerHTML).not.toContain("secret");
    expect(JSON.stringify(controller.state)).not.toContain("secret");
    expect(h.root.textContent).toContain("Account created");
    expect(accountCalls(h).length).toBeGreaterThanOrEqual(2);
    expect(h.root.textContent).toContain("fd-new");
  });

  it("shows the taken-name error and keeps the button disabled until the username changes", async () => {
    const h = harness();
    mockApi(h, (url, options) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname !== "/api/channel-manager/accounts") {
        return jsonResponse(404, { error: "Not found", code: "not_found" });
      }
      if (options?.method === "POST") return jsonResponse(409, { error: "Conflict", code: "name_taken" });
      return jsonResponse(200, { accounts: [account(1, "fd-sydney")] });
    });
    const controller = mount(h);
    await controller.load();
    setValue(h, "#cm-account-username", "fd-sydney");
    setValue(h, "#cm-account-password", "secret");
    submitForm(h);
    await tick();

    const username = h.root.querySelector("#cm-account-username") as HTMLInputElement;
    expect(username.getAttribute("aria-invalid")).toBe("true");
    expect(username.getAttribute("aria-describedby")).toBe("cm-account-username-error");
    expect(h.root.querySelector("#cm-account-username-error")?.textContent).toBe("Username is already taken");
    const submit = h.root.querySelector('[data-form="account"] button[type="submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    username.value = "fd-sydney-2";
    username.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
    expect(submit.disabled).toBe(false);
    expect(h.root.querySelector("#cm-account-username-error")).toBeNull();
    expect(username.getAttribute("aria-invalid")).toBeNull();
  });

  it("escapes a username that contains markup", async () => {
    const h = harness();
    mockApi(h, () => jsonResponse(200, { accounts: [account(1, "<script>alert(1)</script>")] }));
    const controller = mount(h);
    await controller.load();
    expect(h.root.querySelector("script")).toBeNull();
    const row = h.root.querySelector(".cm-accounts-table tbody tr") as HTMLElement;
    expect(row.innerHTML).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(row.textContent).toContain("<script>alert(1)</script>");
  });

  it("keeps the typed password when the form is re-rendered after a validation error", async () => {
    const h = harness();
    mockApi(h, (url) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname !== "/api/channel-manager/accounts") {
        return jsonResponse(404, { error: "Not found", code: "not_found" });
      }
      return jsonResponse(200, { accounts: [account(1, "fd-sydney")] });
    });
    const controller = mount(h);
    await controller.load();
    setValue(h, "#cm-account-username", "");
    setValue(h, "#cm-account-password", "secret");
    const oldPasswordInput = h.root.querySelector("#cm-account-password");
    submitForm(h);
    await tick();
    const passwordInput = h.root.querySelector("#cm-account-password") as HTMLInputElement;
    expect(passwordInput).not.toBe(oldPasswordInput);
    expect(passwordInput.value).toBe("secret");
    expect(h.root.innerHTML).not.toContain("secret");
    expect(JSON.stringify(controller.state)).not.toContain("secret");
  });

  it("keeps the typed password when the server answers name_taken", async () => {
    const h = harness();
    mockApi(h, (url, options) => {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname !== "/api/channel-manager/accounts") {
        return jsonResponse(404, { error: "Not found", code: "not_found" });
      }
      if (options?.method === "POST") return jsonResponse(409, { error: "Conflict", code: "name_taken" });
      return jsonResponse(200, { accounts: [account(1, "fd-sydney")] });
    });
    const controller = mount(h);
    await controller.load();
    setValue(h, "#cm-account-username", "fd-sydney");
    setValue(h, "#cm-account-password", "secret");
    submitForm(h);
    await tick();
    const passwordInput = h.root.querySelector("#cm-account-password") as HTMLInputElement;
    expect(passwordInput.value).toBe("secret");
    expect(h.root.innerHTML).not.toContain("secret");
    expect(JSON.stringify(controller.state)).not.toContain("secret");
  });
});
