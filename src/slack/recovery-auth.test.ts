import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { authorizeRecovery } from "./recovery-auth.ts";

const secret = "synthetic-recovery-secret", now = 1_800_000_000;
function signed(timestamp = String(now), key = secret, scope = "staycrew:slack-drain:v1:") {
  return { "x-staycrew-timestamp": timestamp, "x-staycrew-signature": "v1=" + createHmac("sha256",key).update(scope+timestamp).digest("hex") };
}

describe("recovery caller authentication", () => {
  it("accepts a current scoped signature without receiving the shared secret", () => {
    expect(authorizeRecovery(signed(),secret,now)).toBe(true);
    expect(JSON.stringify(signed())).not.toContain(secret);
  });
  it("expires signatures and rejects timestamps too far in the future", () => {
    expect(authorizeRecovery(signed(),secret,now+61)).toBe(false);
    expect(authorizeRecovery(signed(),secret,now-61)).toBe(false);
    expect(authorizeRecovery(signed(),secret,now+60)).toBe(true);
  });
  it("rejects a different key, scope, timestamp or signature", () => {
    expect(authorizeRecovery(signed(String(now),"other"),secret,now)).toBe(false);
    expect(authorizeRecovery(signed(String(now),secret,"other:"),secret,now)).toBe(false);
    expect(authorizeRecovery({...signed(),"x-staycrew-timestamp":String(now+1)},secret,now)).toBe(false);
    expect(authorizeRecovery({...signed(),"x-staycrew-signature":"v1=invalid"},secret,now)).toBe(false);
  });
  it("rejects missing, malformed and repeated headers", () => {
    expect(authorizeRecovery({},secret,now)).toBe(false);
    for (const timestamp of ["", "1e9", "1800000000.0", "-1", "9".repeat(13)]) expect(authorizeRecovery(signed(timestamp),secret,now)).toBe(false);
    expect(authorizeRecovery({...signed(),"x-staycrew-timestamp":[String(now)]},secret,now)).toBe(false);
    expect(authorizeRecovery({...signed(),"x-staycrew-signature":[signed()["x-staycrew-signature"]]},secret,now)).toBe(false);
  });
  it("keeps bearer callers compatible without accepting empty configuration or fallback", () => {
    expect(authorizeRecovery({authorization:`Bearer ${secret}`},secret,now)).toBe(true);
    expect(authorizeRecovery({...signed(),authorization:"Bearer wrong"},secret,now)).toBe(false);
    expect(authorizeRecovery({authorization:[`Bearer ${secret}`]},secret,now)).toBe(false);
    expect(authorizeRecovery({authorization:"Bearer "},"",now)).toBe(false);
    expect(authorizeRecovery(signed(),"",now)).toBe(false);
  });
});
