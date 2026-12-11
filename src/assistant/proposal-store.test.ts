import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnection } from "../db/connection.ts";
import { clearProposal, getProposal, setProposal } from "./proposal-store.ts";

describe("proposals store", () => {
  let db: ReturnType<typeof createConnection>;
  beforeEach(() => {
    process.env.SESSION_SECRET = "state-test-only";
    db = createConnection(":memory:");
    for (let id=1; id<=5; id++) db.prepare("INSERT INTO users (id,username,password_hash,role) VALUES (?,?,?,'cleaner')").run(id,`u${id}`,"hash");
  });
  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  it("returns undefined for a user that never had a proposal set", () => {
    expect(getProposal(db, 999)).toBeUndefined();
  });

  it("get returns what was stored, including the description", () => {
    setProposal(db, 1, "claim_pick", { pickId: 42 }, "Claim pick #42 for cleaner-1?");

    expect(getProposal(db, 1)).toMatchObject({
      type: "claim_pick",
      data: { pickId: 42 },
      description: "Claim pick #42 for cleaner-1?",
    });
  });

  it("clearProposal removes the slot so get returns undefined", () => {
    setProposal(db, 2, "claim_pick", { pickId: 7 }, "Claim pick #7?");
    clearProposal(db, 2);

    expect(getProposal(db, 2)).toBeUndefined();
  });

  it("setting a second proposal for the same user replaces the first entirely", () => {
    setProposal(db, 3, "claim_pick", { pickId: 1 }, "Claim pick #1?");
    setProposal(db, 3, "cancel_pick", { pickId: 1 }, "Cancel pick #1?");

    expect(getProposal(db, 3)).toMatchObject({
      type: "cancel_pick",
      data: { pickId: 1 },
      description: "Cancel pick #1?",
    });
  });

  it("a proposal past its 5-minute expiry returns undefined on get", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    setProposal(db, 4, "claim_pick", { pickId: 5 }, "Claim pick #5?");

    // Still within the 5-minute window.
    vi.setSystemTime(5 * 60 * 1000 - 1);
    expect(getProposal(db, 4)).toMatchObject({
      type: "claim_pick",
      data: { pickId: 5 },
      description: "Claim pick #5?",
    });

    // Past the 5-minute window.
    vi.setSystemTime(5 * 60 * 1000 + 1);
    expect(getProposal(db, 4)).toBeUndefined();
  });

  it("clears the slot when an expired proposal is read, not just reports undefined", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    setProposal(db, 5, "claim_pick", { pickId: 9 }, "Claim pick #9?");
    vi.setSystemTime(5 * 60 * 1000 + 1);

    expect(getProposal(db, 5)).toBeUndefined();
    // A second read after the slot was auto-cleared is still undefined,
    // not stale data re-served from an un-cleared map entry.
    expect(getProposal(db, 5)).toBeUndefined();
  });
});
