import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const SESSION_SOURCE = readFileSync(new URL("../../public/session.js", import.meta.url), "utf8");

interface Harness {
  dom: JSDOM;
  session: any;
  stayCrew: { setRole: ReturnType<typeof vi.fn>; setUser: ReturnType<typeof vi.fn>; reveal: ReturnType<typeof vi.fn> };
}

let open: Harness | null = null;

function harness(bodyRole = "admin"): Harness {
  const dom = new JSDOM(`<!doctype html><html><body data-role="${bodyRole}"></body></html>`, {
    url: "http://localhost/admin.html",
    runScripts: "outside-only",
  });
  const stayCrew = { setRole: vi.fn(), setUser: vi.fn(), reveal: vi.fn() };
  Object.assign(dom.window, { StayCrew: stayCrew, fetch: vi.fn() });
  dom.window.eval(SESSION_SOURCE);
  const h = { dom, session: (dom.window as any).StayCrewSession, stayCrew };
  open = h as Harness;
  return h as Harness;
}

function jsonResponse(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as unknown as Response;
}

afterEach(() => {
  open?.dom.window.close();
  open = null;
});

describe("role destinations and labels", () => {
  it("sends Storekeepers to Count and Purchasing to Orders", () => {
    const { session } = harness();
    expect(session.destinationFor("admin")).toBe("/home.html");
    expect(session.destinationFor("cleaner")).toBe("/home.html");
    expect(session.destinationFor("storekeeper")).toBe("/stocktake-count.html");
    expect(session.destinationFor("purchasing")).toBe("/stocktake-orders.html");
    expect(session.destinationFor("intern")).toBe("/home.html");
  });

  it("labels every role in plain English", () => {
    const { session } = harness();
    expect(session.roleLabel("admin")).toBe("Admin");
    expect(session.roleLabel("cleaner")).toBe("Cleaner");
    expect(session.roleLabel("storekeeper")).toBe("Storekeeper");
    expect(session.roleLabel("purchasing")).toBe("Purchasing");
    expect(session.roleLabel("intern")).toBe("");
  });
});

describe("fetchSession", () => {
  it("reads the database identity from /api/session", async () => {
    const { session } = harness();
    const fetchMock = vi.fn(async () => jsonResponse(200, { user_id: 7, username: "sam", role: "storekeeper" }));
    expect(await session.fetchSession(fetchMock)).toEqual({ user_id: 7, username: "sam", role: "storekeeper" });
    expect(fetchMock).toHaveBeenCalledWith("/api/session", expect.objectContaining({ headers: { "cache-control": "no-store" } }));
  });

  it("returns null for a signed-out or malformed session", async () => {
    const { session } = harness();
    expect(await session.fetchSession(async () => jsonResponse(401, { error: "Unauthorized" }))).toBeNull();
    expect(await session.fetchSession(async () => jsonResponse(200, { user_id: 1, username: "x", role: "intern" }))).toBeNull();
  });
});

describe("requireRole", () => {
  it("does not apply any shell state until the session response arrives", async () => {
    const { session, stayCrew } = harness("admin");
    let resolve!: (value: Response) => void;
    const slow = new Promise<Response>((done) => { resolve = done; });
    const pending = session.requireRole("admin", { fetch: () => slow, redirect: vi.fn() });
    await Promise.resolve();
    expect(stayCrew.setRole).not.toHaveBeenCalled();
    expect(stayCrew.setUser).not.toHaveBeenCalled();
    expect(stayCrew.reveal).not.toHaveBeenCalled();

    resolve(jsonResponse(200, { user_id: 1, username: "admin", role: "admin" }));
    await pending;
    expect(stayCrew.setRole).toHaveBeenCalledWith("admin");
    expect(stayCrew.setUser).toHaveBeenCalledWith("admin", "admin", undefined);
    expect(stayCrew.reveal).toHaveBeenCalledTimes(1);
  });

  it("redirects a denied direct navigation without flashing admin controls", async () => {
    const { session, stayCrew } = harness("admin");
    const redirect = vi.fn();
    await expect(session.requireRole("admin", {
      fetch: async () => jsonResponse(200, { user_id: 3, username: "skip", role: "storekeeper" }),
      redirect,
    })).rejects.toThrow("not permitted");

    expect(redirect).toHaveBeenCalledWith("/stocktake-count.html");
    expect(stayCrew.setRole).not.toHaveBeenCalled();
    expect(stayCrew.reveal).not.toHaveBeenCalled();
  });

  it("accepts any one of several allowed roles", async () => {
    const { session, stayCrew } = harness("auto");
    const identity = await session.requireRole(["admin", "cleaner"], {
      fetch: async () => jsonResponse(200, { user_id: 4, username: "cl", role: "cleaner" }),
      redirect: vi.fn(),
    });
    expect(identity.role).toBe("cleaner");
    expect(stayCrew.setRole).toHaveBeenCalledWith("cleaner");
    expect(stayCrew.setUser).toHaveBeenCalledWith("cl", "cleaner", undefined);
    expect(stayCrew.reveal).toHaveBeenCalledTimes(1);
  });

  it("sends a signed-out visitor to the sign-in page", async () => {
    const { session } = harness();
    const redirect = vi.fn();
    await expect(session.requireRole("admin", {
      fetch: async () => jsonResponse(401, { error: "Unauthorized" }),
      redirect,
    })).rejects.toThrow("not signed in");
    expect(redirect).toHaveBeenCalledWith("/");
  });

  it("uses the stocktake admin navigation group on stocktake pages", async () => {
    const { session, stayCrew } = harness("stocktake");
    await session.requireRole("admin", {
      fetch: async () => jsonResponse(200, { user_id: 1, username: "admin", role: "admin" }),
      redirect: vi.fn(),
    });
    expect(stayCrew.setRole).toHaveBeenCalledWith("stocktake");
  });
});
