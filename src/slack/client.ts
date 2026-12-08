// Outbound Slack call: post a thread reply with chat.postMessage.
//
// Slack answers HTTP 200 even on failure, with `{ ok: false, error }` in the
// body, so the body is checked, not the status. With SLACK_TEST_STUB=1 no
// network call is made (same idea as ASSISTANT_TEST_STUB). The bot token is
// read from the environment per call and is never logged or put in an error.

const POST_MESSAGE_URL = "https://slack.com/api/chat.postMessage";

export class SlackPostError extends Error {
  readonly code: string;

  constructor(code: unknown, message?: string) {
    const safeCode = typeof code === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(code) && code !== process.env.SLACK_BOT_TOKEN
      ? code : "unknown_error";
    super(message ?? `slack chat.postMessage failed: ${safeCode}`);
    this.code = safeCode;
  }
}

export async function postThreadReply(channel: string, threadTs: string, text: string): Promise<void> {
  if (process.env.SLACK_TEST_STUB === "1") return;
  await sendMessage({ channel, thread_ts: threadTs, text });
}

export async function postMessage(channel: string, text: string): Promise<string> {
  if (process.env.SLACK_TEST_STUB === "1") return `${Math.floor(Date.now() / 1000)}.${String(++stubSequence).padStart(6, "0")}`;
  const result = await sendMessage({ channel, text, mrkdwn: false, unfurl_links: false, unfurl_media: false });
  if (typeof result.ts !== "string" || !result.ts) throw new SlackPostError("missing_timestamp", "Slack did not return a message timestamp.");
  return result.ts;
}

let stubSequence = 0;

async function sendMessage(message: { channel: string; text: string; thread_ts?: string; mrkdwn?: boolean; unfurl_links?: boolean; unfurl_media?: boolean }) {
  const response = await fetch(POST_MESSAGE_URL, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(message),
  });

  const result = (await response.json().catch(() => null)) as { ok?: boolean; error?: unknown; ts?: string } | null;
  if (!response.ok || !result?.ok) {
    throw new SlackPostError(result?.error);
  }
  return result;
}
