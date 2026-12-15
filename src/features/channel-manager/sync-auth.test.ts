import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { authorizeChannelManagerSync, authorizeChannexWebhook, CHANNEL_MANAGER_SYNC_SCOPE } from "./sync-auth.ts";

const secret = "synthetic-scheduler-secret";
const now = 1_800_000_000;

function signed(timestamp = String(now), key = secret, scope = CHANNEL_MANAGER_SYNC_SCOPE): Record<string, string> {
  return {
    "x-staycrew-timestamp": timestamp,
    "x-staycrew-signature": `v1=${createHmac("sha256", key).update(`${scope}:${timestamp}`).digest("hex")}`,
  };
}

describe("authorizeChannexWebhook", () => {
  it("accepts only the exact secret", () => {
    expect(authorizeChannexWebhook({ "x-channex-webhook-secret": "hook-secret" }, "hook-secret")).toBe(true);
    expect(authorizeChannexWebhook({ "x-channex-webhook-secret": "hook-secreT" }, "hook-secret")).toBe(false);
    expect(authorizeChannexWebhook({ "x-channex-webhook-secret": "hook" }, "hook-secret")).toBe(false);
  });

  it("refuses a missing header, an array header and an unset secret", () => {
    expect(authorizeChannexWebhook({}, "hook-secret")).toBe(false);
    expect(authorizeChannexWebhook({ "x-channex-webhook-secret": ["hook-secret"] }, "hook-secret")).toBe(false);
    expect(authorizeChannexWebhook({ "x-channex-webhook-secret": "" }, "")).toBe(false);
    expect(authorizeChannexWebhook({ "x-channex-webhook-secret": "anything" }, "")).toBe(false);
  });
});

describe("authorizeChannelManagerSync", () => {
  it("uses its own scope and accepts a current signature", () => {
    expect(CHANNEL_MANAGER_SYNC_SCOPE).toBe("staycrew:channel-manager-sync:v1");
    expect(authorizeChannelManagerSync(signed(), secret, now)).toBe(true);
    expect(authorizeChannelManagerSync(signed(String(now - 60)), secret, now)).toBe(true);
  });

  it("refuses signatures made for another scope", () => {
    expect(authorizeChannelManagerSync(signed(String(now), secret, "staycrew:stocktake-purge:v1"), secret, now)).toBe(false);
    expect(authorizeChannelManagerSync(signed(String(now), secret, "staycrew:slack-drain:v1"), secret, now)).toBe(false);
  });

  it("refuses forged, expired and malformed signatures and the bearer fallback", () => {
    expect(authorizeChannelManagerSync(signed(String(now), "other"), secret, now)).toBe(false);
    expect(authorizeChannelManagerSync(signed(String(now - 61)), secret, now)).toBe(false);
    expect(authorizeChannelManagerSync(signed(String(now + 61)), secret, now)).toBe(false);
    expect(authorizeChannelManagerSync(signed("soon"), secret, now)).toBe(false);
    expect(authorizeChannelManagerSync({}, secret, now)).toBe(false);
    expect(authorizeChannelManagerSync(signed(), "", now)).toBe(false);
    expect(authorizeChannelManagerSync({ authorization: `Bearer ${secret}` }, secret, now)).toBe(false);
  });
});
