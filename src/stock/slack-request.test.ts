import { afterEach, expect, it, vi } from "vitest";
import { createConnection } from "../db/connection.ts";
import { createItem, updateItem } from "./catalogue.ts";
import { cancelRequest, sendRequest } from "./slack-request.ts";
import { finishSessionAndRequest, saveCount, startSession } from "./sessions.ts";

vi.mock("../slack/client.ts", async (importOriginal) => ({ ...await importOriginal<typeof import("../slack/client.ts")>(), postMessage: vi.fn(), postThreadReply: vi.fn() }));
import { postMessage, postThreadReply } from "../slack/client.ts";

afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

async function draftWithLine(db: ReturnType<typeof createConnection>) {
  const item = await createItem(db, { name: "Foam", category: "Cleaning" });
  const orderId = Number(db.prepare("INSERT INTO purchase_orders (reference, supplier) VALUES ('ST-1', 'Local')").run().lastInsertRowid);
  db.prepare("INSERT INTO purchase_order_lines (order_id, item_id, item_name, counted, requested) VALUES (?, ?, ?, 0, 4)").run(orderId, item.id, item.name);
  return orderId;
}

it("keeps an empty order in draft without posting to Slack", async () => {
  vi.stubEnv("SLACK_TEST_STUB", "1");
  vi.stubEnv("SLACK_CHANNEL_ID", "CSTOCK");
  vi.mocked(postMessage).mockResolvedValueOnce("1700000000.000001");
  const db = createConnection(":memory:");
  try {
    db.exec("INSERT INTO purchase_orders (id, reference, supplier) VALUES (1, 'ST-1', 'Local')");
    const result = await sendRequest(db, 1);
    expect(result).toMatchObject({ ok: false, error: "This order has nothing in it to request." });
    expect(postMessage).not.toHaveBeenCalled();
    expect(db.prepare("SELECT status FROM purchase_orders WHERE id = 1").get()).toEqual({ status: "draft" });
  } finally { db.close(); }
});

it("keeps a draft without calling Slack when the bot token is missing", async () => {
  vi.stubEnv("SLACK_CHANNEL_ID", "CSTOCK");
  vi.stubEnv("SLACK_TEST_STUB", "");
  vi.stubEnv("SLACK_BOT_TOKEN", "");
  const db = createConnection(":memory:");
  try {
    const orderId = await draftWithLine(db);
    expect(await sendRequest(db, orderId)).toMatchObject({ ok: false, reason: "slack", slackCode: "not_configured", error: expect.stringContaining("not configured") });
    expect(postMessage).not.toHaveBeenCalled();
    expect(db.prepare("SELECT status, slack_attempt_id FROM purchase_orders WHERE id = ?").get(orderId)).toEqual({ status: "draft", slack_attempt_id: null });
  } finally { db.close(); }
});

it("freezes once, posts one message per supplier, preserves a failed draft and resends it", async () => {
  vi.stubEnv("SLACK_TEST_STUB", "1");
  vi.stubEnv("SLACK_CHANNEL_ID", "CSTOCK");
  const post = vi.mocked(postMessage);
  post.mockRejectedValueOnce(new Error("Slack unavailable")).mockResolvedValueOnce("1700000000.000002");
  const db = createConnection(":memory:");
  db.exec("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'Dani', 'hash', 'admin')");
  const { session } = await startSession(db, { type: "stock", userId: 1 });
  const item = await createItem(db, { name: "Paper", category: "Cleaning", par: 40, supplier: "A Supply" });
  await createItem(db, { name: "Handwash", category: "Cleaning", par: 4, supplier: "B Supply" });
  await saveCount(db, session.id, item.id, 38);
  const [finished, concurrent] = await Promise.all([finishSessionAndRequest(db, session.id, 1), finishSessionAndRequest(db, session.id, 1)]);
  expect(finished).toMatchObject({ session: { status: "finished" }, orders: [
    { status: "draft" }, { status: "requested", slack_message_ts: "1700000000.000002" },
  ] });
  expect(finished!.requests[0]).toMatchObject({ ok: false, error: expect.stringContaining("draft") });
  expect(post).toHaveBeenCalledTimes(2);
  const message = post.mock.calls[0]![1];
  expect(message).toMatch(/A Supply.*\d{1,2} [A-Z][a-z]{2}/);
  expect(message).toContain("Dani");
  expect(message).toContain("Paper — 2 (par 40, counted 38)");
  expect(await saveCount(db, session.id, item.id, 39)).toEqual({ ok: false, reason: "finished" });

  const second = await finishSessionAndRequest(db, session.id, 1);
  expect([finished, concurrent, second].map((result) => result?.newlyFinished)).toEqual([true, false, false]);
  expect(db.prepare("SELECT count(*) AS n FROM purchase_orders WHERE created_from_session_id = ?").get(session.id)).toEqual({ n: 2 });
  expect(post).toHaveBeenCalledTimes(2);
  await updateItem(db, item.id, { name: "Renamed paper", par: 80 });
  post.mockResolvedValueOnce("1700000000.000003");
  const order = finished!.orders[0]!;
  expect(await sendRequest(db, order.id, 1)).toMatchObject({ ok: true, ts: "1700000000.000003" });
  expect(post.mock.calls[2]?.[1]).toBe(message);
  expect(await cancelRequest(db, order.id, "Request cancelled — recount in progress")).toMatchObject({ ok: true });
  expect(postThreadReply).toHaveBeenCalledWith("CSTOCK", "1700000000.000003", "Request cancelled — recount in progress");
  db.close();
});

it("stays requested after a failed cancellation reply and cancels drafts without posting", async () => {
  vi.stubEnv("SLACK_TEST_STUB", "1");
  const db = createConnection(":memory:");
  try {
    db.exec(`INSERT INTO purchase_orders (id, reference, supplier, status, slack_channel, slack_message_ts) VALUES
      (1, 'ST-1', 'Local', 'requested', 'CSTOCK', '1700000000.000001'), (2, 'ST-2', 'Local', 'draft', NULL, NULL);`);
    vi.mocked(postThreadReply).mockRejectedValueOnce(new Error("Slack unavailable"));
    expect(await cancelRequest(db, 1, "Cancelled")).toMatchObject({ ok: false, reason: "slack" });
    expect(db.prepare("SELECT status, slack_attempt_id FROM purchase_orders WHERE id = 1").get()).toEqual({ status: "requested", slack_attempt_id: null });
    expect(await cancelRequest(db, 2, "Cancelled")).toMatchObject({ ok: true, order: { status: "cancelled" } });
    expect(postThreadReply).toHaveBeenCalledTimes(1);
  } finally { db.close(); }
});

it("lets only one overlapping resend post and refuses cancellation after placement", async () => {
  vi.stubEnv("SLACK_TEST_STUB", "1");
  vi.stubEnv("SLACK_CHANNEL_ID", "CSTOCK");
  const db = createConnection(":memory:");
  db.exec("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'Dani', 'hash', 'admin')");
  const orderId = await draftWithLine(db);
  let posted!: () => void;
  const sending = new Promise<void>((resolve) => { posted = resolve; });
  let finishPost!: (ts: string) => void;
  vi.mocked(postMessage).mockImplementationOnce(() => {
    posted();
    return new Promise((resolve) => { finishPost = resolve; });
  });
  const first = sendRequest(db, orderId, 1);
  await sending;
  expect(await sendRequest(db, orderId, 1)).toMatchObject({ ok: false, reason: "busy" });
  finishPost("1700000000.000005");
  expect(await first).toMatchObject({ ok: true });
  expect(postMessage).toHaveBeenCalledTimes(1);
  db.prepare("UPDATE purchase_orders SET status = 'placed' WHERE id = ?").run(orderId);
  expect(await cancelRequest(db, orderId, "Cancelled")).toMatchObject({ ok: false, reason: "wrong-status" });
  expect(postThreadReply).not.toHaveBeenCalled();
  db.close();
});
