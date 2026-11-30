# Stage 3 checkpoint: assistant instrumentation

**Date:** 27 November 2026
**Status:** implemented and tested locally; no network export or startup provider

This records the assistant instrumentation checkpoint. The subsequent
[28 November Slack/lifecycle checkpoint](stage3-slack-lifecycle-2026-11-28.md)
adds job/delivery observations and bounded provider lifecycle handling.

## Scope and execution

This follows the [telemetry foundation](stage3-telemetry-foundation-2026-11-27.md)
and implements the next part of [ADR 0011](../decisions/0011-langfuse-tracing.md).
Local HEAD and the directly queried GitHub main both remained
`7424519dd0dcabab4d6fbf4a0eace477783ebab7`; foundation work was already present
as uncommitted changes. This checkpoint adds no dependencies.

`runAssistant` keeps its four-argument public interface. An optional trusted
`ctx.telemetry` dependency wraps the existing turn in `assistant.request`.
Its request scope passes through the backend context, outside LangGraph state.
Both loops record each direct `client.messages.create` as a generation.
`runTool` records the shared dispatcher; `searchManuals` records permitted
retrieval; both finalization paths record the shared citation guard.

```text
assistant.request             channel, role, orchestration, duration
  call_model                  requested model category, known SDK token usage
  tool                        allowlisted toolName
    retrieval                 status, scope, chunk IDs and numeric scores
  call_model                  known SDK token usage
  finalize                    citationStatus, unique validated source count
```

The root includes proposal lookup, the model/tool loop and the existing usage
write in its duration. Model spans measure each SDK call; tool/retrieval spans
measure their own work. Actual timing values remain local observations, not
hosted latency benchmarks.

Web route plugin options accept the backend telemetry dependency; Slack worker
dependencies accept the same object. Request bodies, history, attachments and
model tool arguments cannot supply it. The source-inspection endpoint can also
record a standalone retrieval observation without a model call. Invalid auth
still rejects before assistant execution and tracing.

**Startup does not configure a provider.** The runtime remains a no-op unless
backend code supplies `createAssistantTelemetry(provider, env)` with the flag
`ASSISTANT_TELEMETRY=1`. The tests inject an isolated in-memory provider through
these backend seams. Setting the flag or Langfuse keys alone does not activate
external telemetry. Cloud/self-hosted selection and exporter setup remain open.

## Metadata and error contracts

The foundation's scalar fields remain allowlisted. New fields are:

- `toolName`: one of the current 14 business tool names; arbitrary names are dropped.
- `model`: the configured request's `claude-sonnet-5` or `scripted-replay` ID;
  any other configured value becomes `other`, without changing the provider request.
- `scope`: `general` or `property`.
- `retrievedChunks`: at most four numeric records with positive safe-integer
  `id`, cosine `similarity` and optional finite `relevance`. Text, source labels
  and other nested properties are excluded. Relevance is a raw model score,
  not a probability.
- `citationStatus`: `not_needed`, `no_evidence`, `invalid` or `valid`.

The model value becomes Langfuse's generation model attribute. Token totals
come from successful SDK responses only; absent usage stays absent in the
observation. Root spans do not repeat generation usage. The single application
usage write remains unchanged, including known tokens before a later failure.

`sourceCount` on retrieval means returned chunks; on finalization it means
unique validated cited chunks. Citation validity checks current-request source
identity, not whether every generated statement is semantically supported.
Removing citations for the web source panel is not recorded as a rejection.

Returned retrieval statuses such as `unavailable` are retained even when no
exception is thrown. Other completed tool invocations use status `completed`:
this does not imply a business write succeeded, because some tools return a
refusal as ordinary text. That text is not exported or parsed into a new policy.
Exceptions record fixed `Operation failed` status without message/stack/events.

No messages, history, prompts, raw replies, tool arguments/results, uploaded
files, proposal payloads, passwords/hashes, user IDs, cookies or credentials are
recorded. The existing separately opt-in development RAG diagnostic file remains
unchanged and is not a source for Langfuse telemetry.

## Observed native example

An additional native Node 24 run used the real Anthropic SDK with the existing
loopback replay server and fresh synthetic SQLite fixture. The frozen
`confirm-claim` scenario staged Unit 4, verified that it was still unclaimed,
then confirmed it on a second request.

Observed result: two distinct request traces, four generations, two tool spans,
two finalization spans and exactly two usage rows. The property ended with one
claim by Alice. The replay server supplied zero token counts; these are not live
usage measurements. Only safe span attributes, IDs, parents and durations are
saved in ignored `data/archive/stage3-instrumentation/native-claim-trace.json`.

This is an in-memory Langfuse SDK example, not an ingested Langfuse UI trace or
screenshot. No real provider request or Slack send was made.

## Verification

Final local checks on Node 24.14.1:

| Check | Result |
|---|---|
| TypeScript | Passed |
| Telemetry boundary tests | 18/18 |
| New assistant instrumentation tests | 16/16 across both selectors |
| Web/Slack transport tests with injected telemetry | 4/4 |
| Full unit suite, each selector | 424/424 across 50 files |
| SQLite HTTP/WebSocket contracts, each selector | 19/19 |
| PostgreSQL integration, each selector | 43/43 |
| PostgreSQL HTTP/WebSocket contracts, each selector | 19/19 |
| Frozen replay, SQLite and PostgreSQL, each selector | 28/28 |
| SQLite exact reply agreement between selectors | 28/28 |
| Real CPU/pgvector SOP retrieval, each selector | 15/15 positive hits; 29/29 with controls |
| Native Node + real SDK loopback claim example | Passed |

Coverage includes a committed claim followed by a model failure while telemetry
updates fail, span creation/end failures, invalid/currently unsupported citations,
source callback failures, partial usage, password/hash privacy and safe model
normalization. The SOP instrumentation unit tests run real retrieval control
flow with scripted SQL/embedding IO; separate PostgreSQL regressions above run
actual database queries and CPU models with telemetry disabled.

Web tests retain concise replies and separate validated sources. Slack tests
retain citations and reuse the encrypted reply checkpoint after delivery fails.
The retry adds no assistant trace, generation or usage row. They test mocked
Slack delivery, not the Slack service.

Reports are separate, ignored artifacts; no frozen cases, rubric or prior
tracked report changed:

- SQLite comparison: `data/evals/stage2/replay-comparison-8fd621e8-be96-4990-be77-d650312c143c.json`.
- PostgreSQL replay: `data/evals/postgres-replay-legacy-8a0cf9e6-3dc9-48a3-b217-f0a6738ee5e0.json`
  and `data/evals/postgres-replay-langgraph-59b1be1d-72c6-4945-9ec2-4edc0a10b8d1.json`.
- PostgreSQL/HTTP results: directories
  `data/postgres-tests/3ed28705-1290-4685-8ba4-7891b778712f/` and
  `data/postgres-tests/65557265-86a2-4d53-990e-ff15207acc75/`.
- Test logs: `data/archive/stage3-instrumentation/`.

Both PostgreSQL containers used disposable loopback-only tmpfs databases and
were stopped by the existing harness. SQLite HTTP servers were also stopped.
Hosted credentials were not loaded for these runs.

## Remaining work and limits

Slack delivery observations, bounded flush/shutdown lifecycle handling and a
chosen Langfuse destination are still required before external ingestion.
The separate Stage 3 category dataset and CI evaluation step remain future
checkpoints. No service was created, and no telemetry was sent externally.

There was no push, deployment, hosted access, Production data/config change,
Preview permission change, old Fly restart or paid evaluation. The Stage 1 live
report remains 9 pass, 1 partial, 2 fail. Scripted replay proves state/protocol
contracts; valid citations and local traces do not establish live answer accuracy.
