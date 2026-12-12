import { describe, expect, it } from "vitest";
import {
  PURGE_BATCH_LIMIT,
  purgeAuditDetail,
  purgeCandidateCondition,
  UNATTACHED_PHOTO_LIFETIME_HOURS,
} from "./purge.ts";

describe("purge candidate rule", () => {
  it("caps each run at 100 objects", () => {
    expect(PURGE_BATCH_LIMIT).toBe(100);
    expect(UNATTACHED_PHOTO_LIFETIME_HOURS).toBe(24);
  });

  it("covers expired count photos, unattached uploads and explicit removals only", () => {
    const condition = purgeCandidateCondition("img").replace(/\s+/g, " ");
    expect(condition).toContain("img.purged_at IS NULL");
    expect(condition).toContain("img.deleted_at IS NOT NULL");
    expect(condition).toContain("interval '24 hours'");
    expect(condition).toContain("img.kind = 'count_area'");
    expect(condition).toContain("interval '90 days'");
    // Attached order evidence and current item photos never match on their own.
    expect(condition).not.toContain("order_evidence");
    expect(condition).not.toContain("item_photo");
  });

  it("writes one bounded audit summary", () => {
    expect(purgeAuditDetail(3, 1, 2)).toBe("deleted 3, failed 1, remaining 2");
  });
});
