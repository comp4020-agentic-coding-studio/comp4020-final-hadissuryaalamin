// Signed scheduler authentication for the Stocktake clean-up route (task T14).
// It follows the Slack recovery pattern with its own canonical scope, so a
// Slack signature cannot be replayed here. Unlike the Slack job, it never
// accepts the shared secret as a bearer token.

import { createHmac, timingSafeEqual } from "node:crypto";

export const STOCKTAKE_PURGE_SCOPE = "staycrew:stocktake-purge:v1";

type Headers = Record<string, string | string[] | undefined>;

function equal(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True only for a current, correctly scoped HMAC signature. */
export function authorizeStocktakePurge(
  headers: Headers,
  secret: string,
  nowSeconds = Date.now() / 1000,
): boolean {
  if (!secret) return false;
  const timestamp = headers["x-staycrew-timestamp"];
  const signature = headers["x-staycrew-signature"];
  if (typeof timestamp !== "string" || typeof signature !== "string") return false;
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > 60) return false;
  const expected = "v1=" + createHmac("sha256", secret)
    .update(`${STOCKTAKE_PURGE_SCOPE}:${timestamp}`)
    .digest("hex");
  return equal(signature, expected);
}
