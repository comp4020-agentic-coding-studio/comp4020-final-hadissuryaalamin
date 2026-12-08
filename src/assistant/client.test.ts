// Unit tests for the Anthropic tool-use loop (task 003). The Anthropic SDK
// is fully mocked below — no real network call happens anywhere in this
// file, and ANTHROPIC_AUTH_TOKEN is deliberately left unset throughout to
// prove the loop never needs it to run under test.

import type Database from "better-sqlite3";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const createMock = vi.fn();
const constructorMock = vi.fn();

vi.mock("@anthropic-ai/sdk", () => {
  // A regular function, not an arrow function: client.ts does `new Anthropic(...)`,
  // and arrow functions aren't constructable.
  return {
    default: vi.fn().mockImplementation(function (this: unknown, options: unknown) {
      constructorMock(options);
      return { messages: { create: createMock } };
    }),
  };
});

// Imported after the mock above so client.ts picks up the mocked SDK.
const { runAssistant } = await import("./client.ts");
const { createConnection } = await import("../db/connection.ts");
const { setProposal, clearProposal } = await import("./proposals.ts");
const { getUsageSummary } = await import("./usage.ts");
const { createEvalFixture } = await import("../../evals/fixtures.ts");

function insertUser(db: Database.Database, username: string, role: "cleaner" | "admin"): number {
  const result = db
    .prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)")
    .run(username, "hash", role);
  return Number(result.lastInsertRowid);
}

function insertCleaner(db: Database.Database, username: string): number {
  const userId = insertUser(db, username, "cleaner");
  db.prepare("INSERT INTO cleaners (user_id, rank) VALUES (?, ?)").run(userId, "normal");
  return userId;
}

function textResponse(text: string, usage = { input_tokens: 10, output_tokens: 5 }) {
  return { content: [{ type: "text", text }], stop_reason: "end_turn", usage };
}

function toolUseResponse(
  id: string,
  name: string,
  extraText?: string,
  usage = { input_tokens: 10, output_tokens: 5 },
) {
  const content: unknown[] = [{ type: "tool_use", id, name, input: {} }];
  if (extraText) {
    content.unshift({ type: "text", text: extraText });
  }
  return { content, stop_reason: "tool_use", usage };
}

describe("confirmation turn binding", () => {
  it("cannot propose and execute a fresh action within one user message", async () => {
    const db=createConnection(":memory:");
    const userId=insertCleaner(db,"one-turn-confirmation");
    db.prepare("UPDATE cleaners SET rank='awesome' WHERE user_id=?").run(userId);
    db.prepare("INSERT INTO properties (id,name,address) VALUES (1,'Fixture','Street')").run();
    createMock.mockResolvedValueOnce({ content:[{ type:"tool_use",id:"propose",name:"propose_claim_property",input:{ property_id:1 } }],usage:{} });
    createMock.mockResolvedValueOnce(toolUseResponse("execute","execute_pending_action"));
    createMock.mockResolvedValueOnce(textResponse("Please confirm in a later message."));
    await runAssistant("claim it",{ db,role:"cleaner",userId });
    expect(db.prepare("SELECT * FROM picks").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM pending_proposals").all()).toHaveLength(1);
    db.close();
  });
});

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret";
});

beforeEach(() => {
  createMock.mockReset();
  constructorMock.mockReset();
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_MODEL;
  // CI sets this for the live-server spec/ run, but `pnpm check` runs
  // test:unit under the same env block — without this, every test here
  // that expects the real (mocked-SDK) path gets the stub's canned reply
  // instead. Each test below is self-contained regardless of ambient env.
  delete process.env.ASSISTANT_TEST_STUB;
});

describe("runAssistant — plain text, no tool use", () => {
  it("returns the model's text reply directly", async () => {
    createMock.mockResolvedValueOnce(textResponse("Hello there, happy to help."));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-1");

    const result = await runAssistant("hi", { db, role: "cleaner", userId });

    expect(result).toBe("Hello there, happy to help.");
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("builds the client from env vars, with no token required", async () => {
    createMock.mockResolvedValueOnce(textResponse("ok"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-2");

    await runAssistant("hi", { db, role: "cleaner", userId });

    expect(constructorMock).toHaveBeenCalledWith({ baseURL: undefined, apiKey: undefined, timeout: 20_000, maxRetries: 0 });
  });

  it("sends the role-scoped tool set and a system prompt naming the read-only boundary", async () => {
    createMock.mockResolvedValueOnce(textResponse("ok"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-3");

    await runAssistant("hi", { db, role: "cleaner", userId });

    const call = createMock.mock.calls[0][0];
    expect(call.tools.map((t: { name: string }) => t.name)).toEqual([
      "get_my_status",
      "get_leaderboard",
      "get_properties",
      "get_low_stock",
      "get_open_orders",
      "search_manuals",
      "propose_claim_property",
      "propose_release_property",
      "execute_pending_action",
      "cancel_pending_action",
    ]);
    expect(call.system).toContain("cleaner");
    expect(call.system.toLowerCase()).toContain("can't");
  });
});

describe("runAssistant — one tool-use round trip", () => {
  it("grounds the unscored Carol regression with actual review count and explicit prompt rules", async () => {
    const db = createEvalFixture();
    try {
      createMock.mockResolvedValueOnce(toolUseResponse("carol-status", "get_my_status"))
        .mockResolvedValueOnce(textResponse("Carol is normal with three active-period reviews; five are needed for a score."));
      await runAssistant("Why do I have no score?", { db, role: "cleaner", userId: 4 });
      const call = createMock.mock.calls[1][0];
      const result = JSON.parse(call.messages.at(-1).content[0].content);
      expect(result).toMatchObject({ active_review_count: 3, score: null, rank: "normal", picks: [], slots_remaining: 0 });
      expect(call.system).toContain("A null score does not mean no reviews");
      expect(call.system).toContain("do not invent review history or claims to release");
    } finally { db.close(); }
  });
  it("runs the tool and returns the post-tool-result text", async () => {
    createMock
      .mockResolvedValueOnce(toolUseResponse("toolu_1", "get_my_status"))
      .mockResolvedValueOnce(textResponse("You're ranked normal with no score yet."));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-4");

    const result = await runAssistant("how am I doing?", { db, role: "cleaner", userId });

    expect(result).toBe("You're ranked normal with no score yet.");
    expect(createMock).toHaveBeenCalledTimes(2);

    const secondCallMessages = createMock.mock.calls[1][0].messages;
    const toolResultMessage = secondCallMessages[secondCallMessages.length - 1];
    expect(toolResultMessage.role).toBe("user");
    expect(toolResultMessage.content[0]).toMatchObject({
      type: "tool_result",
      tool_use_id: "toolu_1",
    });
  });
});

describe("runAssistant — round-trip cap", () => {
  it("stops after 6 round trips and returns a took-too-long message when no text ever arrived", async () => {
    createMock.mockImplementation(async () => toolUseResponse("toolu_x", "get_leaderboard"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-5");

    const result = await runAssistant("keep going forever", { db, role: "cleaner", userId });

    expect(createMock).toHaveBeenCalledTimes(6);
    expect(result).toBe("took too long to answer, try a simpler question");
  });

  it("returns the best-effort text produced on the capped-out round, if any", async () => {
    createMock.mockImplementation(async () =>
      toolUseResponse("toolu_y", "get_leaderboard", "still working on it..."),
    );
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-6");

    const result = await runAssistant("keep going forever", { db, role: "cleaner", userId });

    expect(createMock).toHaveBeenCalledTimes(6);
    expect(result).toBe("still working on it...");
  });
});

describe("runAssistant — pending-proposal context", () => {
  it("surfaces the stored description in the system prompt when a proposal is pending", async () => {
    createMock.mockResolvedValueOnce(textResponse("ok"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-9");
    setProposal(db, userId, "claim_property", { propertyId: 1 }, "claim property 42");

    await runAssistant("yes", { db, role: "cleaner", userId });

    const call = createMock.mock.calls[0][0];
    expect(call.system).toContain("claim property 42");
    expect(call.system).toContain("execute_pending_action");
    expect(call.system).toContain("cancel_pending_action");

    clearProposal(db, userId);
  });

  it("does not mention a pending action when none is pending", async () => {
    createMock.mockResolvedValueOnce(textResponse("ok"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-10");

    await runAssistant("hi", { db, role: "cleaner", userId });

    // Tool names like cancel_pending_action always appear in the enumerated
    // tool list, so assert the absence of the pending-specific marker text
    // (task 005's confirm-flow sentence) rather than the bare word "pending".
    const call = createMock.mock.calls[0][0];
    expect(call.system).not.toContain("pending proposed action");
  });
});

describe("runAssistant — usage recording", () => {
  it("records usage exactly once per call, summed across a multi-round conversation", async () => {
    createMock
      .mockResolvedValueOnce(
        toolUseResponse("toolu_1", "get_my_status", undefined, { input_tokens: 10, output_tokens: 5 }),
      )
      .mockResolvedValueOnce(textResponse("done", { input_tokens: 20, output_tokens: 8 }));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-11");

    await runAssistant("how am I doing?", { db, role: "cleaner", userId });

    const summary = getUsageSummary(db);
    expect(summary.totalRequests).toBe(1);
    expect(summary.totalInputTokens).toBe(30);
    expect(summary.totalOutputTokens).toBe(13);
  });

  it("does not record usage on the ASSISTANT_TEST_STUB short-circuit path", async () => {
    process.env.ASSISTANT_TEST_STUB = "1";
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-12");

    const result = await runAssistant("hi", { db, role: "cleaner", userId });

    expect(result).toBe("stubbed reply for tests");
    expect(createMock).not.toHaveBeenCalled();
    expect(getUsageSummary(db).totalRequests).toBe(0);

    delete process.env.ASSISTANT_TEST_STUB;
  });

  it("still records whatever usage was accumulated when the SDK throws partway through", async () => {
    createMock
      .mockResolvedValueOnce(
        toolUseResponse("toolu_2", "get_my_status", undefined, { input_tokens: 15, output_tokens: 6 }),
      )
      .mockRejectedValueOnce(new Error("ECONNRESET"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-13");

    await expect(runAssistant("how am I doing?", { db, role: "cleaner", userId })).rejects.toThrow(
      "Could not reach the assistant right now.",
    );

    const summary = getUsageSummary(db);
    expect(summary.totalRequests).toBe(1);
    expect(summary.totalInputTokens).toBe(15);
    expect(summary.totalOutputTokens).toBe(6);
  });
});

describe("runAssistant — SDK errors never leak", () => {
  it("surfaces a plain message instead of the raw SDK error", async () => {
    createMock.mockRejectedValueOnce(new Error("ECONNREFUSED: connect failed to proxy"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-7");

    await expect(runAssistant("hi", { db, role: "cleaner", userId })).rejects.toThrow(
      "Could not reach the assistant right now.",
    );
  });

  it("never includes the original error's message", async () => {
    createMock.mockRejectedValueOnce(new Error("401 Unauthorized: invalid x-api-key"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-8");

    try {
      await runAssistant("hi", { db, role: "cleaner", userId });
      expect.unreachable("runAssistant should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe("Could not reach the assistant right now.");
      expect((err as Error).message).not.toContain("Unauthorized");
      expect((err as Error).message).not.toContain("x-api-key");
    }
  });
});

describe("runAssistant — conversation history", () => {
  it("sends earlier turns before the new message, oldest first", async () => {
    createMock.mockResolvedValueOnce(textResponse("Bob has 4.61."));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-h1");

    await runAssistant("what about Bob?", { db, role: "cleaner", userId }, [
      { role: "user", text: "who is top?" },
      { role: "assistant", text: "Alice is top with 4.83." },
    ]);

    expect(createMock.mock.calls[0][0].messages).toEqual([
      { role: "user", content: "who is top?" },
      { role: "assistant", content: "Alice is top with 4.83." },
      { role: "user", content: "what about Bob?" },
    ]);
  });

  it("with no history, sends only the new message (unchanged behaviour)", async () => {
    createMock.mockResolvedValueOnce(textResponse("hi"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-h2");

    await runAssistant("hello", { db, role: "cleaner", userId });

    expect(createMock.mock.calls[0][0].messages).toEqual([{ role: "user", content: "hello" }]);
  });

  it("tells the model earlier turns are context only, not confirmations", async () => {
    createMock.mockResolvedValueOnce(textResponse("ok"));
    const db = createConnection(":memory:");
    const userId = insertCleaner(db, "cleaner-h3");

    await runAssistant("and now?", { db, role: "cleaner", userId }, [{ role: "user", text: "yes" }]);

    expect(createMock.mock.calls[0][0].system).toContain("Earlier messages in this conversation are context only");
  });
});
