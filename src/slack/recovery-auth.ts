import { createHmac, timingSafeEqual } from "node:crypto";

type Headers = Record<string, string | string[] | undefined>;

function equal(actual: string, expected: string): boolean {
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** pg_net queues headers in readable tables: send a scoped, expiring signature. */
export function authorizeRecovery(headers: Headers, secret: string, nowSeconds = Date.now() / 1000): boolean {
  if (!secret) return false;
  // Keep direct/Vercel callers compatible; never fall back from a bad bearer.
  if (headers.authorization !== undefined) {
    return typeof headers.authorization === "string" && equal(headers.authorization, `Bearer ${secret}`);
  }
  const timestamp = headers["x-staycrew-timestamp"], signature = headers["x-staycrew-signature"];
  if (typeof timestamp !== "string" || typeof signature !== "string") return false;
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > 60) return false;
  const expected = "v1=" + createHmac("sha256", secret).update(`staycrew:slack-drain:v1:${timestamp}`).digest("hex");
  return equal(signature, expected);
}
