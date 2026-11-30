import { createServer } from "node:http";
import type { EvalTurn } from "./golden.ts";

/** Scripted Anthropic protocol responses, not an LLM or the app's test stub. */
export async function startReplayServer() {
  let plan: EvalTurn | undefined;
  let requests = 0;
  let failure: string | undefined;
  let finalReply: ((results: { content?: string }[]) => string) | undefined;
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== "POST" || request.url !== "/v1/messages" || !plan) {
        throw new Error("Unexpected replay request");
      }
      let raw = "";
      for await (const chunk of request) {
        raw += chunk;
        if (raw.length > 1_000_000) throw new Error("Replay request too large");
      }
      const body = JSON.parse(raw) as {
        messages: { role: string; content: string | { type: string; content?: string }[] }[];
      };
      const last = body.messages.at(-1);
      const content: unknown[] = [];
      if (requests === 0) {
        if (last?.role !== "user" || last.content !== plan.message) {
          throw new Error("The latest message did not reach the assistant");
        }
        content.push(...plan.calls.map((call, index) => ({
          type: "tool_use", id: `replay_${index}`, name: call.name, input: call.input ?? {},
        })));
        if (content.length === 0) {
          content.push({ type: "text", text: plan.replayReply ?? "Nothing pending to confirm." });
        }
      } else if (requests === 1 && plan.calls.length > 0 && Array.isArray(last?.content)) {
        const results = last.content.filter((block) => block.type === "tool_result");
        if (results.length !== plan.calls.length) throw new Error("Missing tool result in the assistant loop");
        // Frozen replay echoes real tool results; newer datasets may supply a scripted response.
        content.push({ type: "text", text: finalReply ? finalReply(results) : results.map((block) => block.content).join("\n") });
      } else {
        throw new Error("Unexpected extra round in the assistant loop");
      }
      requests++;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        id: `msg_replay_${requests}`, type: "message", role: "assistant", model: "scripted-replay",
        content, stop_reason: content.some((block) => (block as { type: string }).type === "tool_use") ? "tool_use" : "end_turn",
        stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 },
      }));
    } catch (error) {
      failure = error instanceof Error ? error.message : "Replay request failed";
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: failure } }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No replay server address");
  return {
    baseURL: `http://127.0.0.1:${address.port}`,
    // Additional scripted datasets may supply a final response; frozen replay still echoes tool results.
    begin(turn: EvalTurn, reply?: (results: { content?: string }[]) => string) {
      plan = turn; requests = 0; failure = undefined; finalReply = reply;
    },
    verify() {
      if (failure) throw new Error(failure);
      if (requests !== (plan?.calls.length ? 2 : 1)) throw new Error("Replay was not consumed completely");
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}
