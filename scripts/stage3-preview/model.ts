import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { GOLDEN_SET, type ReplayCall } from "../../evals/golden.ts";
import { MANUAL_CASES } from "../../evals/stage3/v1.ts";

const baseline = ["alice-status", "confirm-claim", "cancel-claim", "job-status"];
const turns = baseline.flatMap((id) => GOLDEN_SET.find((test) => test.id === id)!.turns);
const manual = MANUAL_CASES.find((test) => test.id === "sop-lost-item-return")!;
export const PREVIEW_MESSAGES = [...new Set([...turns.map((turn) => turn.message), manual.message])];
export const PREVIEW_MODEL_TOKEN = "stage3-loopback-fixture";

type Block = { type: string; id?: string; name?: string; input?: unknown; content?: unknown; tool_use_id?: string };
type ModelRequest = { model?: string; tools?: { name: string }[]; messages?: { role: string; content: string | Block[] }[] };

/** Stateless fixed responses: concurrent web/Slack turns cannot share a mutable replay plan. */
export function previewResponse(body: ModelRequest) {
  if (body.model !== "scripted-replay" || !Array.isArray(body.messages)) throw new Error("Invalid synthetic request");
  const prompt = body.messages.findLast((message) => message.role === "user" && typeof message.content === "string")?.content;
  if (typeof prompt !== "string" || !PREVIEW_MESSAGES.includes(prompt)) throw new Error("Unknown synthetic message");
  const test = turns.find((turn) => turn.message === prompt);
  const calls: ReplayCall[] = prompt === manual.message
    ? [{ name: "search_manuals", input: { query: manual.query } }] : test!.calls;
  if (calls.some((call) => !body.tools?.some((tool) => tool.name === call.name))) throw new Error("Tool unavailable for this role");
  const last = body.messages.at(-1);
  let content: unknown[];
  if (last?.role === "user" && typeof last.content === "string") {
    content = calls.length ? calls.map((call) => ({ type: "tool_use", id: `preview_${randomUUID()}`, name: call.name, input: call.input ?? {} }))
      : [{ type: "text", text: test?.replayReply ?? "I cannot perform that action." }];
  } else {
    const results = Array.isArray(last?.content) ? last.content : [];
    const previous = body.messages.at(-2);
    const uses = Array.isArray(previous?.content) ? previous.content : [];
    if (!calls.length || last?.role !== "user" || previous?.role !== "assistant" || results.length !== calls.length ||
      calls.some((call, index) => uses[index]?.type !== "tool_use" || uses[index]?.name !== call.name ||
        results[index]?.type !== "tool_result" || results[index]?.tool_use_id !== uses[index]?.id || typeof results[index]?.content !== "string")) {
      throw new Error("Invalid synthetic tool results");
    }
    let reply = results.map((block) => block.content).join("\n");
    if (prompt === manual.message) {
      const search = JSON.parse(String(results[0].content)) as { chunks?: { id: number; source: string; chunk_text: string }[] };
      const evidence = search.chunks?.find((chunk) => chunk.source === manual.source && chunk.chunk_text.includes(manual.fact));
      reply = evidence ? `${manual.scriptedAnswer} From: ${evidence.source} [chunk ${evidence.id}].`
        : "I don't know: required evidence was not retrieved.";
    }
    content = [{ type: "text", text: reply }];
  }
  return { id: `msg_preview_${randomUUID()}`, type: "message", role: "assistant", model: "scripted-replay", content,
    stop_reason: content.some((block) => (block as Block).type === "tool_use") ? "tool_use" : "end_turn",
    stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } };
}

export async function startPreviewModel() {
  let requests = 0;
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== "POST" || request.url !== "/v1/messages" || request.headers["x-api-key"] !== PREVIEW_MODEL_TOKEN) {
        throw new Error("Invalid synthetic endpoint");
      }
      let raw = "";
      for await (const chunk of request) { raw += chunk; if (Buffer.byteLength(raw) > 1_000_000) throw new Error("Request too large"); }
      const body = previewResponse(JSON.parse(raw) as ModelRequest);
      requests++;
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(body));
    } catch {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Synthetic Preview accepts only its documented messages and protocol." } }));
    }
  });
  server.requestTimeout = 5_000;
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No synthetic listener");
  return { baseURL: `http://127.0.0.1:${address.port}`, requests: () => requests,
    async close() { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); } };
}
