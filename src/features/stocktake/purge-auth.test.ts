import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { authorizeStocktakePurge, STOCKTAKE_PURGE_SCOPE } from "./purge-auth.ts";

const secret = "synthetic-scheduler-secret";
const now = 1_800_000_000;

function signed(timestamp = String(now), key = secret, scope = STOCKTAKE_PURGE_SCOPE): Record<string, string> {
  return {
    "x-staycrew-timestamp": timestamp,
    "x-staycrew-signature": `v1=${createHmac("sha256", key).update(`${scope}:${timestamp}`).digest("hex")}`,
  };
}

describe("Stocktake purge signature", () => {
  it("uses its own canonical scope and accepts a current signature", () => {
    expect(STOCKTAKE_PURGE_SCOPE).toBe("staycrew:stocktake-purge:v1");
    expect(authorizeStocktakePurge(signed(), secret, now)).toBe(true);
    expect(authorizeStocktakePurge(signed(String(now - 60)), secret, now)).toBe(true);
    expect(authorizeStocktakePurge(signed(String(now + 60)), secret, now)).toBe(true);
  });

  it("refuses a signature made for the Slack drain scope", () => {
    expect(authorizeStocktakePurge(signed(String(now), secret, "staycrew:slack-drain:v1"), secret, now)).toBe(false);
  });

  it("refuses forged, expired, future and malformed signatures", () => {
    expect(authorizeStocktakePurge(signed(String(now), "other-secret"), secret, now)).toBe(false);
    expect(authorizeStocktakePurge(signed(String(now - 61)), secret, now)).toBe(false);
    expect(authorizeStocktakePurge(signed(String(now + 61)), secret, now)).toBe(false);
    expect(authorizeStocktakePurge(signed("soon"), secret, now)).toBe(false);
    expect(authorizeStocktakePurge({}, secret, now)).toBe(false);
    expect(authorizeStocktakePurge({ "x-staycrew-timestamp": String(now) }, secret, now)).toBe(false);
    expect(authorizeStocktakePurge({ ...signed(), "x-staycrew-timestamp": [String(now)] }, secret, now)).toBe(false);
    expect(authorizeStocktakePurge({ ...signed(), "x-staycrew-signature": "v1=not-hex" }, secret, now)).toBe(false);
    expect(authorizeStocktakePurge(signed(), "", now)).toBe(false);
  });

  it("refuses the bearer fallback even with the correct secret", () => {
    expect(authorizeStocktakePurge({ authorization: `Bearer ${secret}` }, secret, now)).toBe(false);
    expect(authorizeStocktakePurge({ authorization: secret }, secret, now)).toBe(false);
  });
});
