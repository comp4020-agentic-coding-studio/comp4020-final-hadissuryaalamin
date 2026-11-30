# 0011: Explicit, opt-in Langfuse observations

**Status:** opt-in Tokyo Cloud ingestion, API read-back and supplied LangGraph tree screenshot verified; hosted runtime acceptance pending
**Date:** 27 November 2026

## Context

Web and Slack share `runAssistant`, with selectable legacy and LangGraph loops.
Both loops call the Anthropic SDK directly. A LangChain callback alone does not
instrument those calls. Messages, tool inputs and proposal data can contain
passwords, password hashes and uploaded file contents.

## Foundation decision (27 November 2026)

Use explicit Langfuse observations with OpenTelemetry. Start with pinned
`@langfuse/tracing` 6.1.1 and `@opentelemetry/api` 1.9.0. Use
`@opentelemetry/sdk-trace` 2.12.0 for local in-memory tests only. Node 24
satisfies these packages' engine requirements. API 1.10.0 is excluded by the
trace SDK's peer range. Do not relax pnpm's package-age or build policies.

The first implementation checkpoint adds only the telemetry boundary and its
offline tests. Tracing is disabled unless explicitly enabled. Use manual
observations wrapping spans from an explicitly supplied provider, and explicit
parents. Use the official `sdk-trace` successor to the deprecated
`sdk-trace-base` package. Do not register a
global OpenTelemetry provider, auto-instrument HTTP/database clients, capture
function arguments/results, or record raw exceptions. Only allowlisted metadata
and bounded numeric evidence/usage metrics may reach observations. Keep business
execution outside telemetry error recovery: a telemetry failure must never
retry an action or replace its result/error.

Do not install or construct a network exporter in this checkpoint. Langfuse
credentials alone must not enable tracing. Cloud versus self-hosted hosting,
region and external data export remain undecided. Local tests use synthetic
data and an in-memory exporter; they do not require a database or model service.

The foundation checkpoint is followed by local request, individual SDK call,
shared tool/retrieval/finalization instrumentation. The 28 November checkpoint
adds per-attempt Slack job/delivery observations and bounded flush/shutdown.
Keep authorization, proposal
version guards, current-request citations and the single database usage write.
Web responses schedule flush with the existing background lifecycle; workers
flush in an outer `finally`. Each lifecycle wait is bounded to two seconds.
Concurrent flushes share one provider operation; only application close shuts
down the enabled provider. Hosted ingestion/lifecycle acceptance remains open.
The frozen golden set and existing reports stay unchanged; new SOP/refusal
cases belong to a separately versioned Stage 3 dataset. Paid evaluation and
Production changes require new owner instructions.

The separate Stage 3 dataset and free CI command are now implemented locally.
They preserve frozen cases and report database, claims, manual and refusal
contracts for both selectors. Model choices and answer wording remain scripted;
tokens are null and timings represent local execution. See the
[category evaluation checkpoint](../checkpoints/stage3-evaluation-2026-11-28.md).
No exporter or hosted ingestion is added by this evaluation.

## Cloud hosting decision (28 November 2026)

The owner selected Langfuse Cloud Hobby in Tokyo. Begin with a separate
synthetic Stage 3 project. Do not change Production configuration or deploy.
Keep the allowlisted observation fields and explicit parent/provider boundary;
do not capture prompts, replies, tool arguments/results, document text, account
identifiers, cookies, credentials or raw errors.

Add the official OTLP HTTP/JSON exporter
`@opentelemetry/exporter-trace-otlp-http` 0.223.0, the version paired with the
existing `@opentelemetry/sdk-trace` 2.12.0. Move that SDK into runtime
dependencies and pin `@opentelemetry/resources` 2.12.0 for an explicit static
service resource. The latest exporter uses OpenTelemetry 3/API 1.10 and is not
compatible with our existing pins. Langfuse SDK classes already attach the
observation attributes; the documented OTLP endpoint accepts them directly.
Use an isolated batch provider with no global registration or auto-instrumentation.

Require `ASSISTANT_TELEMETRY=1`, the exact Tokyo HTTPS base URL, and both project
keys before constructing a provider. Invalid configuration disables telemetry
without breaking assistant startup. Keys alone never enable export. Application
startup may inject the configured provider; existing request/worker flush and
owner-only shutdown apply. A local smoke command uses only synthetic fixtures
and the loopback scripted model. Actual Cloud ingestion and UI verification
remain pending project credentials.

The 28 November [ingestion checkpoint](../checkpoints/stage3-cloud-ingestion-2026-11-28.md)
subsequently verified authentication, successful export and two synthetic traces
through Observations API v2. The initial 401 attempt was retained; the owner
corrected the local keys before one new successful attempt. The owner's later
LangGraph Tree screenshot was visually reviewed and embedded in the README.
Legacy's separate UI review and actual hosted application lifecycle acceptance
remain open.

References checked for this decision: [Langfuse OTLP ingestion](https://langfuse.com/integrations/native/opentelemetry),
[isolated providers](https://langfuse.com/docs/observability/sdk/advanced-features#isolated-tracer-provider),
and official npm metadata for the pinned exporter and trace SDK.

## Readable outcomes decision (30 November 2026)

The owner requested trace results that can be understood directly in Langfuse.
Add an allowlisted `outcome` enum, human-readable node labels and a generated
Preview output containing only approved outcome/scenario enums. This is a
structured telemetry summary, never raw model/tool output. Inputs, identifiers,
chat text, proposal descriptions, attachments and exceptions remain excluded.

Claim outcomes come from existing validation/result branches and are published
only after the tool returns successfully, after the confirmation transaction
has completed. `completed` remains an execution status, distinct from business
success. Delivery outcomes reflect the outbound send's return/throw; `delivered`
means the Slack API accepted the reply, not that a person read it. The local
Cloud demo uses the real durable worker with a fake sender, intentionally fails
one confirmation delivery, and verifies reply reuse without executing the claim
or model again. No real Slack send, paid model, schema change or Production
rollout is introduced.

## Temporary synthetic input/output decision (30 November 2026)

The owner explicitly requested complete visible input/output for learning,
with a later return to the previous capture policy. Add a `--show-demo-io`
option to the synthetic smoke command. Only that command can pass the explicit
factory capability, and capture requires a trusted synthetic root as well.
Application startup does not read a global raw-capture environment flag.

Capture explicit logical inputs/results for request, model, tool, finalization,
worker and delivery scopes. Do not capture graph state, database/SDK clients,
HTTP headers or environment objects. Redact credential/password/cookie fields,
known runtime secrets and credential-like strings before observations reach
the exporter. Bound snapshots and preserve ordinary telemetry failure isolation.
The existing enum summaries stay alongside debug results. Default capture stays
unchanged; running without the command flag disables future detailed captures.
Previously exported debug traces are retained until separately removed.

## Evidence limits

In-memory SDK observations can establish nesting, safe fields and lifecycle
contracts. They cannot establish Langfuse ingestion, UI rendering, Vercel flush
reliability or live answer quality. Implementation and test results are recorded
in the [foundation checkpoint](../checkpoints/stage3-telemetry-foundation-2026-11-27.md),
the [assistant instrumentation checkpoint](../checkpoints/stage3-assistant-tracing-2026-11-27.md)
and [Slack/lifecycle checkpoint](../checkpoints/stage3-slack-lifecycle-2026-11-28.md).

## References

Checked on 27 November 2026:

- [SDK overview and compatibility](https://langfuse.com/docs/observability/sdk/overview)
- [Manual observations](https://langfuse.com/docs/observability/sdk/instrumentation)
- [Isolated provider](https://langfuse.com/docs/observability/sdk/advanced-features#isolated-tracerprovider)
- [Sensitive data masking](https://langfuse.com/docs/observability/features/masking)
- [Tracing registry metadata](https://registry.npmjs.org/@langfuse/tracing/6.1.1)
- [Trace SDK registry metadata](https://registry.npmjs.org/@opentelemetry/sdk-trace/2.12.0)
