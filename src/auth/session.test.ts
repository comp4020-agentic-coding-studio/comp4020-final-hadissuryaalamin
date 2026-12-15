import { createHmac } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createSessionToken, readSessionCookie, verifySessionToken } from "./session.ts";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret";
});

describe("session tokens", () => {
  it("round-trips a payload", () => {
    const token = createSessionToken({ user_id: 42, role: "admin" });
    expect(verifySessionToken(token)).toEqual({ user_id: 42, role: "admin" });
  });

  it("rejects a tampered token", () => {
    const token = createSessionToken({ user_id: 42, role: "cleaner" });
    const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    expect(verifySessionToken(tampered)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const token = createSessionToken({ user_id: 1, role: "cleaner" }, { SESSION_SECRET: "other-secret" } as NodeJS.ProcessEnv);
    expect(verifySessionToken(token)).toBeNull();
  });

  it("rejects malformed or missing input", () => {
    expect(verifySessionToken("not-a-token")).toBeNull();
    expect(verifySessionToken("")).toBeNull();
    expect(verifySessionToken(undefined)).toBeNull();
    expect(verifySessionToken(null)).toBeNull();
  });

  it("accepts every session role", () => {
    for (const role of ["admin", "cleaner", "storekeeper", "purchasing", "frontdesk"] as const) {
      expect(verifySessionToken(createSessionToken({ user_id: 5, role }))).toEqual({ user_id: 5, role });
    }
  });

  it("rejects an unknown role", () => {
    const body = Buffer.from(JSON.stringify({ user_id: 5, role: "intern" }), "utf8").toString("base64url");
    const signature = createHmac("sha256", "test-secret").update(body).digest("base64url");
    expect(verifySessionToken(`${body}.${signature}`)).toBeNull();
  });
});

describe("readSessionCookie", () => {
  it("extracts the session cookie's value from a Cookie header", () => {
    expect(readSessionCookie("other=1; session=abc.def; another=2")).toBe("abc.def");
  });

  it("returns undefined when the cookie is absent", () => {
    expect(readSessionCookie("other=1")).toBeUndefined();
    expect(readSessionCookie(undefined)).toBeUndefined();
  });

  it("does not throw on a malformed percent-encoded value", () => {
    expect(() => readSessionCookie("session=%E0%A4%A")).not.toThrow();
    expect(readSessionCookie("session=%E0%A4%A")).toBeUndefined();
    expect(readSessionCookie("session=abc; session=%E0%A4%A")).toBe("abc");
  });
});
