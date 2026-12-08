import { randomUUID } from "node:crypto";
import type { ApplicationDatabase } from "../db/postgres.ts";
import { postMessage, postThreadReply, SlackPostError } from "../slack/client.ts";
import { getOrder, ORDER_COLUMNS, orderLines, type PurchaseOrder, type PurchaseOrderLine } from "./orders.ts";
import type { StocktakeType } from "./catalogue.ts";

const SLACK_LEASE_MS = 60_000;
const DRAFT_ERROR = "Slack did not confirm the request. The order is still a draft. You can retry it from Orders.";
export const RECOUNT_REPLY = "Request cancelled — recount in progress";

type RequestSession = { type: StocktakeType; finished_at: string | null; counter: string | null };
type RequestFailure = { ok: false; reason: "not-found" | "wrong-status" | "empty-order" | "busy" | "slack"; error: string; slackCode?: string };
export type SendRequestResult = RequestFailure | { ok: true; ts: string; text: string; url: string; order: PurchaseOrder };

const hasSlackToken = () => process.env.SLACK_TEST_STUB === "1" || Boolean(process.env.SLACK_BOT_TOKEN?.trim());
const slackErrorCode = (error: unknown) => error instanceof SlackPostError ? error.code : "request_failed";

export function requestAuditDetail(orderId: number, result: { ok: true } | RequestFailure): string {
  return `order #${orderId}${!result.ok && result.slackCode ? ` (Slack: ${result.slackCode})` : ""}`;
}

export function composeRequest(order: PurchaseOrder & { lines: PurchaseOrderLine[] }, session?: RequestSession): string {
  const date = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "short", day: "numeric", month: "short" })
    .format(new Date(session?.finished_at ?? order.created_at));
  const source = session ? `From the ${session.type === "stock" ? "Stock" : "Capital Linen"} count finished by ${session.counter ?? "a former account"}` : "From StayCrew";
  return [
    `Stock request · ${order.supplier} · ${date}`,
    source,
    "",
    ...order.lines.map(({ item_name, requested, counted }) => `• ${item_name} — ${requested} (par ${requested + counted}, counted ${counted})`),
    "",
    `Order ${order.reference} in StayCrew · reply here once it is ordered`,
  ].join("\n");
}

async function claimSlackAttempt(db: ApplicationDatabase, order: PurchaseOrder): Promise<string | undefined> {
  const attemptId = randomUUID();
  const now = Date.now();
  const claimed = await db.prepare(`UPDATE purchase_orders SET slack_attempt_id = ?, slack_attempt_at = ?
    WHERE id = ? AND status = ? AND (slack_attempt_id IS NULL OR slack_attempt_at <= ?)`).run(
    attemptId, new Date(now).toISOString(), order.id, order.status, new Date(now - SLACK_LEASE_MS).toISOString(),
  );
  return claimed.changes === 1 ? attemptId : undefined;
}

async function releaseSlackAttempt(db: ApplicationDatabase, id: number, attemptId: string): Promise<void> {
  await db.prepare("UPDATE purchase_orders SET slack_attempt_id = NULL, slack_attempt_at = NULL WHERE id = ? AND slack_attempt_id = ?").run(id, attemptId);
}

export async function sendRequest(db: ApplicationDatabase, orderId: number, userId?: number): Promise<SendRequestResult> {
  const order = await getOrder(db, orderId);
  if (!order) return { ok: false, reason: "not-found", error: "That order does not exist." };
  if (order.status !== "draft") return { ok: false, reason: "wrong-status", error: "Only a draft order can be sent to Slack." };
  const lines = await orderLines(db, orderId);
  if (!lines.length) return { ok: false, reason: "empty-order", error: "This order has nothing in it to request." };
  const channel = process.env.SLACK_CHANNEL_ID?.trim();
  if (!channel || !hasSlackToken()) return { ok: false, reason: "slack", slackCode: "not_configured", error: "Slack is not configured. The order is still a draft." };

  const session = order.created_from_session_id === null ? undefined : await db.prepare(`SELECT s.type, s.finished_at, u.username AS counter
    FROM stocktake_sessions s LEFT JOIN users u ON u.id = s.counted_by WHERE s.id = ?`).get(order.created_from_session_id) as RequestSession | undefined;
  const text = composeRequest({ ...order, lines }, session);
  const attemptId = await claimSlackAttempt(db, order);
  if (!attemptId) return { ok: false, reason: "busy", error: "That order changed or another Slack request is in progress." };

  let ts: string;
  try {
    ts = await postMessage(channel, text);
  } catch (error) {
    await releaseSlackAttempt(db, orderId, attemptId);
    return { ok: false, reason: "slack", slackCode: slackErrorCode(error), error: DRAFT_ERROR };
  }
  const sent = await db.prepare(`UPDATE purchase_orders SET status = 'requested', requested_by = ?, requested_at = ?,
    slack_channel = ?, slack_message_ts = ?, slack_attempt_id = NULL, slack_attempt_at = NULL
    WHERE id = ? AND slack_attempt_id = ? RETURNING ${ORDER_COLUMNS}`).get(userId ?? null, new Date().toISOString(), channel, ts, orderId, attemptId) as PurchaseOrder | undefined;
  if (!sent) return { ok: false, reason: "busy", error: "Slack accepted the request, but the order changed before its link could be saved." };
  return { ok: true, ts, text, url: `https://app.slack.com/archives/${encodeURIComponent(channel)}/p${ts.replace(".", "")}`, order: sent };
}

export async function cancelRequest(db: ApplicationDatabase, orderId: number, reason: string): Promise<RequestFailure | { ok: true; order: PurchaseOrder }> {
  const order = await getOrder(db, orderId);
  if (!order) return { ok: false, reason: "not-found", error: "That order does not exist." };
  if (order.status === "cancelled") return { ok: true, order };
  if (order.status !== "draft" && order.status !== "requested") {
    return { ok: false, reason: "wrong-status", error: "Only draft or requested orders can be cancelled." };
  }
  if (order.status === "requested" && !hasSlackToken()) {
    return { ok: false, reason: "slack", slackCode: "not_configured", error: "Slack is not configured. The order is still requested." };
  }
  const attemptId = await claimSlackAttempt(db, order);
  if (!attemptId) return { ok: false, reason: "busy", error: "That order changed or another Slack request is in progress." };
  if (order.status === "requested") {
    try {
      if (!order.slack_channel || !order.slack_message_ts) throw new SlackPostError("missing_thread");
      await postThreadReply(order.slack_channel, order.slack_message_ts, reason);
    } catch (error) {
      await releaseSlackAttempt(db, orderId, attemptId);
      return { ok: false, reason: "slack", slackCode: slackErrorCode(error), error: "The Slack cancellation could not be posted. The order is still requested." };
    }
  }
  const cancelled = await db.prepare(`UPDATE purchase_orders SET status = 'cancelled', slack_attempt_id = NULL, slack_attempt_at = NULL
    WHERE id = ? AND slack_attempt_id = ? RETURNING ${ORDER_COLUMNS}`).get(orderId, attemptId) as PurchaseOrder | undefined;
  if (!cancelled) return { ok: false, reason: "busy", error: "The order changed during cancellation." };
  return { ok: true, order: cancelled };
}
