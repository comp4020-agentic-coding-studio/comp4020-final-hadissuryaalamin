import { ROOT_CONTEXT, trace, type Span, type SpanContext, type TracerProvider } from "@opentelemetry/api";
import { LangfuseGeneration, LangfuseRetriever, LangfuseSpan, LangfuseTool,
  type LangfuseGenerationAttributes } from "@langfuse/tracing";
import * as z from "zod";

const observations = {
  "assistant.request": LangfuseSpan,
  call_model: LangfuseGeneration,
  tool: LangfuseTool,
  retrieval: LangfuseRetriever,
  finalize: LangfuseSpan,
  "slack.job": LangfuseSpan,
  "slack.delivery": LangfuseSpan,
};
type ObservationName = keyof typeof observations;

const outcomeLabels = {
  proposal_created: "Claim proposal: proposal_created",
  claim_created: "Confirm claim: claim_created",
  already_claimed: "Claim refused: already_claimed",
  no_free_slot: "Claim refused: no_free_slot",
  property_not_found: "Claim refused: property_not_found",
  cleaner_profile_missing: "Claim refused: cleaner_profile_missing",
  invalid_input: "Action refused: invalid_input",
  forbidden: "Action refused: forbidden",
  no_pending_proposal: "Confirmation refused: no_pending_proposal",
  action_not_supported: "Action refused: action_not_supported",
  delivered: "Slack reply: delivered",
  delivery_failed: "Slack reply: delivery_failed",
  scenario_verified: "Demo assertions passed",
} as const;
export type TraceOutcome = keyof typeof outcomeLabels;
const outcomeSchema = z.enum(Object.keys(outcomeLabels) as [TraceOutcome, ...TraceOutcome[]]);

// Metadata contains no free text or arbitrary payloads.
const safeData = z.object({
  channel: z.enum(["web", "slack", "eval"]).optional(),
  role: z.enum(["admin", "cleaner"]).optional(),
  orchestration: z.enum(["legacy", "langgraph"]).optional(),
  synthetic: z.boolean().optional(),
  debugIO: z.boolean().optional(),
  scenario: z.enum(["claim_delivery_retry"]).optional(),
  outcome: outcomeSchema.optional(),
  status: z.enum(["ok", "completed", "error", "unavailable", "no_matches", "forbidden", "invalid_input", "lease_lost"]).optional(),
  attempt: z.number().int().min(1).max(5).optional(),
  reusedReply: z.boolean().optional(),
  fallbackReply: z.boolean().optional(),
  model: z.enum(["claude-sonnet-5", "scripted-replay", "other"]).optional(),
  toolName: z.enum([
    "get_my_status", "get_leaderboard", "get_properties", "get_reviews_summary", "get_low_stock", "get_open_orders", "search_manuals",
    "propose_claim_property", "propose_release_property", "execute_pending_action", "cancel_pending_action",
    "propose_review_batch_from_file", "propose_create_cleaners_from_file", "propose_create_properties_from_file",
    "propose_create_cleaner", "propose_create_properties",
  ]).optional(),
  scope: z.enum(["general", "property"]).optional(),
  citationStatus: z.enum(["not_needed", "no_evidence", "invalid", "valid"]).optional(),
  retrievedChunks: z.array(z.object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    similarity: z.number().min(-1).max(1),
    relevance: z.number().optional(),
  })).max(4).optional(),
  sourceCount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  inputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  outputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});

function attributes(name: ObservationName, data: unknown): LangfuseGenerationAttributes {
  const parsed = safeData.safeParse(data);
  if (!parsed.success) return {};
  const { inputTokens, outputTokens, model, ...metadata } = parsed.data;
  return {
    metadata,
    ...(metadata.status === "error" ? { level: "ERROR" as const, statusMessage: "Operation failed" } : {}),
    // Generated summaries only; caller-supplied input/output still never reach the SDK.
    ...(metadata.outcome ? { output: { outcome: metadata.outcome,
      ...(metadata.scenario ? { scenario: metadata.scenario } : {}) },
      statusMessage: outcomeLabels[metadata.outcome] } : {}),
    ...(name === "call_model" && model !== undefined ? { model } : {}),
    // Root spans never repeat generation usage in token/cost aggregation.
    ...(name === "call_model" && (inputTokens !== undefined || outputTokens !== undefined) ? {
      usageDetails: {
        ...(inputTokens !== undefined ? { input: inputTokens } : {}),
        ...(outputTokens !== undefined ? { output: outputTokens } : {}),
      },
    } : {}),
  };
}

export interface TelemetryScope {
  update(data: unknown): void;
  recordDemoIO(data: { input?: unknown; output?: unknown }): void;
  observe<T>(name: ObservationName, data: unknown, work: (scope: TelemetryScope) => T | Promise<T>): Promise<T>;
}

export type AssistantTelemetry = Pick<TelemetryScope, "observe">;

export interface TelemetryProvider extends TracerProvider {
  forceFlush(options?: { timeoutMillis?: number }): Promise<void>;
  shutdown(): Promise<void>;
}

export interface ManagedTelemetry extends AssistantTelemetry {
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

const LIFECYCLE_TIMEOUT_MS = 2_000;

/** Explicit synthetic demo snapshots only; never dump a client, context or graph state. */
function demoSnapshot(value: unknown): unknown {
  const secrets = ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "SESSION_SECRET", "DATABASE_URL",
    "SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"]
    .map((key) => process.env[key]).filter((value): value is string => Boolean(value && value.length >= 8));
  const json = JSON.stringify(value, (key, item) => {
    if (/password|secret|authorization|cookie|credential|connectionstring|database_?url|api[_-]?key|(?:access|refresh|session)[_-]?token/i.test(key) ||
      /^(headers|env|db|graphState|attachedFile)$/i.test(key)) return "[REDACTED]";
    if (item instanceof Error) return { error: "Operation failed" };
    if (typeof item !== "string") return item;
    for (const secret of secrets) item = item.replaceAll(secret, "[REDACTED]");
    return item.replace(/\b(?:sk-ant-|sk-lf-|pk-lf-|xox[baprs]-)[A-Za-z0-9_-]+/g, "[REDACTED]")
      .replace(/\bpostgres(?:ql)?:\/\/[^\s"'<>]+/g, "[REDACTED]");
  });
  if (json === undefined) return null;
  if (json.length > 200_000) return { truncated: true, characters: json.length, preview: json.slice(0, 200_000) };
  return JSON.parse(json);
}

/** Bounds waiting, not the exporter's underlying IO; late rejections are still consumed. */
async function settleWithinDeadline(operation: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      operation.catch(() => {}),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, LIFECYCLE_TIMEOUT_MS); }),
    ]);
  } finally { clearTimeout(timer); }
}

/** Backend model configuration is not a free-text telemetry field. */
export function telemetryModel(model: string): "claude-sonnet-5" | "scripted-replay" | "other" {
  return model === "claude-sonnet-5" || model === "scripted-replay" ? model : "other";
}

/** Explicit provider only: enabling the flag or supplying credentials never creates an exporter. */
export function createAssistantTelemetry(
  provider?: TelemetryProvider,
  env: NodeJS.ProcessEnv = process.env,
  options: { syntheticIO?: boolean } = {},
): ManagedTelemetry {
  const enabled = env.ASSISTANT_TELEMETRY === "1" && provider !== undefined;
  let stopped = false;
  let pendingFlush: Promise<void> | undefined;
  let pendingShutdown: Promise<void> | undefined;

  function flush(): Promise<void> {
    if (!enabled || stopped) return Promise.resolve();
    // Concurrent requests share one flush. A timed-out exporter is not restarted.
    pendingFlush ??= Promise.resolve().then(() => provider!.forceFlush({ timeoutMillis: LIFECYCLE_TIMEOUT_MS }))
      .catch(() => {}).finally(() => { pendingFlush = undefined; });
    return settleWithinDeadline(pendingFlush);
  }

  function shutdown(): Promise<void> {
    if (!enabled) return Promise.resolve();
    stopped = true;
    // SDK shutdown drains its span processors; never shut down after individual requests.
    return pendingShutdown ??= settleWithinDeadline(Promise.resolve().then(() => provider!.shutdown()));
  }

  async function observe<T>(name: ObservationName, data: unknown,
    work: (scope: TelemetryScope) => T | Promise<T>, parent?: SpanContext, active = enabled, inheritedSynthetic = false): Promise<T> {
    let synthetic = inheritedSynthetic;
    if (!parent && options.syntheticIO === true) {
      try {
        const rootData = safeData.safeParse(data);
        synthetic = rootData.success && rootData.data.synthetic === true;
      } catch { synthetic = false; }
    }
    const captureIO = options.syntheticIO === true && synthetic;
    const io: { input?: unknown; output?: unknown } = {};
    let summary: unknown;
    let span: Span | undefined;
    let observation: LangfuseSpan | LangfuseGeneration | LangfuseTool | LangfuseRetriever | undefined;
    let childParent: SpanContext | undefined;
    if (active && !stopped && Object.hasOwn(observations, name)) {
      try {
        // Starting from ROOT_CONTEXT excludes ambient identity and unrelated active traces.
        const context = parent ? trace.setSpanContext(ROOT_CONTEXT, parent) : ROOT_CONTEXT;
        const values = attributes(name, data);
        summary = values.output;
        span = provider!.getTracer("langfuse-sdk").startSpan(values.output !== undefined ? values.statusMessage! : name, {}, context);
        observation = new observations[name]({ otelSpan: span, attributes: values });
        childParent = span.spanContext();
      } catch { /* Telemetry failure must not skip or replay business work. */ }
    }
    const scope: TelemetryScope = {
      update(data) {
        try {
          const values = attributes(name, data);
          const label = values.output !== undefined ? values.statusMessage : undefined;
          if (values.output !== undefined) summary = values.output;
          if (captureIO && Object.hasOwn(io, "output")) values.output = summary === undefined ? io.output : { summary, result: io.output };
          observation?.update(values);
          if (label) span?.updateName(label);
        } catch { /* Drop unsafe/unrecordable telemetry. */ }
      },
      recordDemoIO(data) {
        if (!captureIO || !observation) return;
        try {
          if (Object.hasOwn(data, "input")) io.input = demoSnapshot(data.input);
          if (Object.hasOwn(data, "output")) io.output = demoSnapshot(data.output);
          observation.update({
            ...(Object.hasOwn(io, "input") ? { input: io.input } : {}),
            ...(Object.hasOwn(io, "output") ? { output: summary === undefined ? io.output : { summary, result: io.output } } : {}),
          });
        } catch { /* Debug capture cannot change business work or reveal serialization errors. */ }
      },
      observe(childName, childData, childWork) {
        return observe(childName, childData, childWork, childParent, childParent !== undefined, synthetic);
      },
    };
    try {
      return await work(scope);
    } catch (error) {
      scope.update({ status: "error" });
      throw error;
    } finally {
      try { span?.end(); } catch { /* Ending a span must not change the operation's result. */ }
    }
  }

  return { observe: (name, data, work) => observe(name, data, work), flush, shutdown };
}

export const disabledTelemetry = createAssistantTelemetry(undefined, {});
