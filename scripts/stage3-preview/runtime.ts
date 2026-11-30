import type { IncomingMessage, ServerResponse } from "node:http";
import { PREVIEW_MODEL_TOKEN, startPreviewModel } from "./model.ts";

export const PREVIEW_PROJECT = "pkfgxqnjozfjkfzsflpo";
export const PREVIEW_ROLE = "staycrew_stage3_preview";

export function assertPreviewEnvironment(env: NodeJS.ProcessEnv) {
  const url = new URL(env.DATABASE_URL ?? "");
  if (env.VERCEL !== "1" || env.VERCEL_ENV !== "preview" ||
    url.hostname !== "aws-1-ap-southeast-2.pooler.supabase.com" || url.port !== "6543" ||
    url.username !== `${PREVIEW_ROLE}.${PREVIEW_PROJECT}` || url.pathname !== "/postgres" || url.search ||
    env.ASSISTANT_TEST_STUB !== "0" || env.SLACK_TEST_STUB !== "1" || env.SLACK_BOT_TOKEN ||
    env.ANTHROPIC_AUTH_TOKEN !== PREVIEW_MODEL_TOKEN || env.ANTHROPIC_MODEL !== "scripted-replay" ||
    env.ANTHROPIC_API_KEY || env.IMPORT_DATABASE_URL || env.RAG_DATABASE_URL ||
    (env.ANTHROPIC_BASE_URL && !/^http:\/\/127\.0\.0\.1:\d+$/.test(env.ANTHROPIC_BASE_URL)) ||
    !["legacy", "langgraph"].includes(env.ASSISTANT_ORCHESTRATION ?? "")) {
    throw new Error("Synthetic Preview configuration rejected");
  }
}

type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

/** Packaged separately; the normal application entrypoint never imports this module. */
export function createPreviewHandler(loadApplication: () => Promise<{ default: Handler }>): Handler {
  let initialized: Promise<Handler> | undefined;
  const initialize = async () => {
    assertPreviewEnvironment(process.env);
    const model = await startPreviewModel();
    process.env.ANTHROPIC_BASE_URL = model.baseURL;
    try { return (await loadApplication()).default; }
    catch { await model.close(); throw new Error("Synthetic Preview initialization failed"); }
  };
  return async (request, response) => {
    try {
      initialized ??= initialize().catch((error: unknown) => { initialized = undefined; throw error; });
      await (await initialized)(request, response);
    } catch {
      if (!response.headersSent) { response.statusCode = 503; response.end("Synthetic Preview unavailable."); }
      else response.destroy();
    }
  };
}
