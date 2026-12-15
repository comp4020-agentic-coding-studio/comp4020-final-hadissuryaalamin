// Machine-to-machine authentication for Channel Manager (FR-09, NFR-01).
// Two separate checks, so a credential for one cannot be replayed on the other:
// the Channex webhook shared secret, and a scoped scheduler HMAC that follows
// the Stocktake purge pattern and never accepts a bearer token.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const CHANNEL_MANAGER_SYNC_SCOPE = "staycrew:channel-manager-sync:v1";

type Headers = Record<string, string | string[] | undefined>;

function equal(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Compares digests, so the length of the secret is not revealed by timing. */
function secretsMatch(actual: string, expected: string): boolean {
  const a = createHash("sha256").update(actual).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** True only when `x-channex-webhook-secret` equals the configured secret. An
 * unset secret refuses everything, so a missing setting is never a free pass. */
export function authorizeChannexWebhook(headers: Headers, secret: string): boolean {
  if (!secret) return false;
  const value = headers["x-channex-webhook-secret"];
  if (typeof value !== "string" || value === "") return false;
  return secretsMatch(value, secret);
}

/** True only for a current, correctly scoped HMAC signature. */
export function authorizeChannelManagerSync(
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
    .update(`${CHANNEL_MANAGER_SYNC_SCOPE}:${timestamp}`)
    .digest("hex");
  return equal(signature, expected);
}
