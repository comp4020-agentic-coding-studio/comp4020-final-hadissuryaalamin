# Stage 3 checkpoint: local telemetry foundation

**Date:** 27 November 2026
**Status:** implemented locally; not connected to web or Slack requests

This is the historical foundation checkpoint. The subsequent
[assistant instrumentation checkpoint](stage3-assistant-tracing-2026-11-27.md)
connects these observations to real application control flow and extends the
metadata allowlist. Its evidence and remaining deployment limits are separate.

## Scope

This checkpoint implements [ADR 0011](../decisions/0011-langfuse-tracing.md)'s
small telemetry boundary in `src/assistant/telemetry.ts`. It uses the real
Langfuse observation classes, with spans created by an explicitly supplied
OpenTelemetry provider. The application entry points, Anthropic calls, tools,
proposal storage, authorization, retrieval, citations and usage writes are
unchanged. There is no network exporter or Langfuse service setup.

The repository was clean before work. Local HEAD and the directly queried
GitHub `origin/main` both resolved to
`7424519dd0dcabab4d6fbf4a0eace477783ebab7`. This differs from the preceding
inspection checkpoint, when remote main was still six commits behind. No push
or fetch was needed for this checkpoint.

## Dependencies

Pinned runtime dependencies:

- `@langfuse/tracing` 6.1.1
- `@opentelemetry/api` 1.9.0

Pinned development dependency:

- `@opentelemetry/sdk-trace` 2.12.0, for in-memory tests

The trace SDK's API peer range excludes 1.10.0, so do not select that newer API
version independently. The official `sdk-trace` package replaces deprecated
`sdk-trace-base`; the latter remains an automatically resolved optional peer
of the existing transitive LangSmith package. No LangSmith integration or
configuration was added. Existing LangChain/LangGraph versions are unchanged.

Installation used pnpm 11.9.0, its existing ignored workspace-local store and
`--ignore-scripts`. Package-age and native-build policies are unchanged.

## Opt-in and safe data

`createAssistantTelemetry(provider, env)` records only when
`env.ASSISTANT_TELEMETRY === "1"` and a provider is explicitly supplied. The
environment defaults to `process.env`. An absent, invalid or disabled flag is
a no-op. Credentials do not create a provider or enable an exporter.

**Setting this flag on the current app does not instrument requests.** No
application caller imports the new module yet. Provider wiring, real request
instrumentation and network export are later checkpoints.

The returned `observe(name, data, work)` executes `work` once. Its scope offers
`update(data)` and nested `observe` calls without exposing the underlying span.
Allowed operation names are `assistant.request`, `call_model`, `tool`,
`retrieval` and `finalize`.

Allowed data fields:

| Field | Validation |
|---|---|
| `channel` | `web`, `slack`, `eval` |
| `role` | `admin`, `cleaner` |
| `orchestration` | `legacy`, `langgraph` |
| `synthetic` | Boolean |
| `status` | `ok`, `error`, `unavailable`, `no_matches`, `forbidden`, `invalid_input` |
| `sourceCount` | Nonnegative safe integer |
| `inputTokens`, `outputTokens` | Nonnegative safe integers; generation usage only |

Unknown fields are stripped. Invalid recognized values drop that data update.
No free-text field, raw input/output, credentials, cookies, attachment,
proposal payload or graph state is accepted. Token fields are excluded from
metadata and written to `usageDetails` only on `call_model`, so root spans do
not duplicate token aggregation. Model/tool identifiers and retrieval evidence
identifiers will need their own safe contracts during actual instrumentation.

Each root starts from `ROOT_CONTEXT`, excluding unrelated active traces and
ambient identity. Explicit child contexts keep concurrent roots separate. The
module does not register a global provider or use automatic IO/error capture.

Span creation, update and end failures are swallowed without logging their
raw exceptions. A business exception retains its original identity and records
only fixed telemetry status `Operation failed`. Work is never retried. If parent
span creation fails, descendants execute without recording orphaned spans.

## Observed local example

The synthetic SOP test records six completed observations in one trace:

```text
assistant.request
  call_model     generation usage: input 10, output 5
  tool
    retrieval    status ok, sourceCount 2
  call_model     generation usage: input 15, output 7
  finalize       sourceCount 1
```

These numbers are synthetic. The work returns `Notify the Admin.` while private
question/query/excerpt/model-output sentinels are absent from recorded span
attributes. This example tests the telemetry boundary, not the actual assistant,
SOP retrieval, citation validation or live token efficiency.

A second test interleaves two synthetic requests and then simulates a later
claim confirmation. It verifies three distinct traces and correct tool parents.
Those callbacks do not perform business writes; the existing frozen replay
separately checks real proposal/confirmation behavior with synthetic SQLite.

## Verification

Final checks on Node 24.14.1:

| Check | Result |
|---|---|
| TypeScript | Passed |
| New telemetry tests | 17/17 |
| Full unit suite, legacy | 407/407 across 49 files |
| Full unit suite, LangGraph | 407/407 across 49 files |
| SQLite HTTP/WebSocket contracts, each selector | 19/19, including both shipped invariants |
| Frozen SQLite replay, each selector | 28/28; 28/28 exact replies between selectors |
| Native Node ESM smoke test | Two nested in-memory observations; passed |

The HTTP apps used disposable in-memory SQLite, synthetic accounts and
assistant/Slack stubs; both processes were stopped. Replay used the real SDK
against loopback scripted responses. The separate ignored comparison report is
`data/evals/stage2/replay-comparison-ae4cfe5b-1303-4a6d-ac22-aa6ab74e92d4.json`;
it records the pre-checkpoint HEAD, dirty source state and runtime hashes.
No frozen dataset, rubric or prior tracked report changed.

Run the focused offline checks without a pnpm shell shim:

```sh
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vitest/vitest.mjs run --config vitest.unit.config.ts src/assistant/telemetry.test.ts --maxWorkers=1
```

## Remaining checkpoints and limits

Next, instrument actual assistant operations while retaining the existing
behavior, and verify failure isolation against real synthetic business work.
Decide Langfuse Cloud versus self-hosted and its data destination before service
creation or external export. Bounded flush and shutdown handling for Vercel,
Slack workers and evaluation processes still need implementation and tests.

No PostgreSQL integration rerun, real embedding inference, Langfuse ingestion/UI
check, hosted lifecycle check, paid model call, Slack delivery, push, deployment,
Production access or database migration was performed. The Stage 1 live report
remains 9 pass, 1 partial, 2 fail. In-memory traces and scripted replay establish
contracts, not live answer accuracy or reliable delivery after process death.
