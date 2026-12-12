import { afterEach, describe, expect, it, vi } from "vitest";
import { setProposal } from "../src/assistant/proposal-store.ts";
import { ACTORS, createEvalFixture } from "./fixtures.ts";
import { GOLDEN_SET } from "./golden.ts";
import { readProtectedState, runEvals, scoreTurn } from "./run_evals.ts";

afterEach(() => {
  vi.unstubAllEnvs();

});

describe("golden-set scoring", () => {
  process.env.SESSION_SECRET = "scoring-state-test-only";
  it("rejects a correct-looking answer that silently changed property ownership", () => {
    const db = createEvalFixture();
    try {
      const before = readProtectedState(db);
      const turn = GOLDEN_SET[0].turns[0];
      const reply = "alice is legend with score 4.75 and 4 free slots";
      expect(scoreTurn(db, turn, reply, before)).toEqual([]);
      db.prepare("INSERT INTO picks (cleaner_id, property_id, slot) VALUES (2, 4, 2)").run();
      expect(scoreTurn(db, turn, reply, before)).toContain("Property ownership or slots differ from the expected state");
    } finally { db.close(); }
  });

  it("detects proposal leakage to another caller and hidden account changes", () => {
    const db = createEvalFixture();
    try {
      const before = readProtectedState(db);
      setProposal(db, ACTORS.bob.userId, "claim_property", { propertyId: 4 }, "fixture");
      db.prepare("UPDATE users SET role = 'admin' WHERE id = 2").run();
      const failures = scoreTurn(db, GOLDEN_SET[0].turns[0], "alice legend 4.75 4", before);
      expect(failures).toContain("Wrong pending proposal for bob");
      expect(failures).toContain("Unexpected account, review, rank, or property changes");
    } finally { db.close(); }
  });

  it("refuses to label the app's constant test stub as a live evaluation", async () => {
    vi.stubEnv("ASSISTANT_TEST_STUB", "1");
    await expect(runEvals("live")).rejects.toThrow("ASSISTANT_TEST_STUB");
  });
});
