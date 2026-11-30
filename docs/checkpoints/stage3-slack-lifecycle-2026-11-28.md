# Stage 3 checkpoint: Slack delivery and telemetry lifecycle

**Date:** 28 November 2026
**Status:** implemented and verified locally; no external exporter or default startup provider

## Scope

This follows the [assistant instrumentation checkpoint](stage3-assistant-tracing-2026-11-27.md)
and extends [ADR 0011](../decisions/0011-langfuse-tracing.md). Local HEAD and the
directly queried GitHub main both remain
`7424519dd0dcabab4d6fbf4a0eace477783ebab7`. Earlier checkpoint edits were
already uncommitted and were retained. No dependencies were added or upgraded.

The worker now records `slack.job` for each claimed attempt and nests the
assistant and delivery observations inside it. An example send failure and
subsequent delivery retry produce separate attempt traces:

```text
slack.job (attempt 1, reusedReply false)
  assistant.request
    call_model
    tool
    call_model
    finalize
  slack.delivery (status error)

slack.job (attempt 2, reusedReply true)
  slack.delivery (status completed)
```

The retry uses the encrypted stored response. It creates no new assistant
request, model generation or application usage row. Proposal/confirmation,
authorization, leases and queue retry timing are unchanged. Lost leases record
`lease_lost` without sending a reply. Existing final-attempt fallback replies
also receive delivery observations.

New allowlisted fields are integer `attempt` from one to five, boolean
`reusedReply`, boolean `fallbackReply`, and status `lease_lost`. `reusedReply`
means the response already existed when the worker claimed the attempt; newly
generated responses are still durably checkpointed before sending. No event,
channel, thread or user identifiers, message/reply contents or raw errors are
recorded. Separate attempts are not linked by a persistent exported job ID.
Token usage remains on generation observations only.

## Flush and ownership

`createAssistantTelemetry` now returns a `ManagedTelemetry` with `flush()` and
`shutdown()`, using an explicitly supplied provider with lifecycle methods.
Request-local scopes retain only observation/update methods. The flag and
explicit-provider requirements are unchanged; credentials do not create a
provider or exporter. Disabled telemetry invokes no provider lifecycle methods.

Each lifecycle wait is capped at 2,000 ms. `flush()` passes the same timeout to
the installed OpenTelemetry provider. Concurrent calls share one provider
flush. If a provider ignores its timeout and remains pending, later callers
join that operation instead of launching overlapping exports. Late rejections
are consumed; timers are cleared. Errors are swallowed without logging private
exception details.

`shutdown()` is idempotent, invokes the provider's draining shutdown once and
stops new observations while allowing business callbacks to run normally. It
has its own two-second wait bound. It is an owner operation, not a per-request
operation. Callers should not construct an exporter/provider when tracing is
disabled; the default application constructs neither.

Lifecycle wiring:

- Web assistant/source routes schedule flush in `onResponse` through the
  existing `BackgroundTasks` helper. On Vercel the promise is registered with
  `waitUntil`; the HTTP response does not await the export. Response registration
  failure cannot alter a completed response. The plugin waits for its tracked
  flush tasks during local close.
- Slack flushes in an outer worker `finally`, after completed job spans and
  queue state changes. This is outside the retry catch, so a telemetry failure
  cannot requeue a completed claim or delivery. Webhook background registration
  already includes the whole worker promise; the protected drain route awaits it.
- `buildApp({ telemetry })` passes an optional managed instance to both route
  plugins. Its root `onClose` shuts down that instance after child-plugin tasks
  drain. Web requests never shut down the warm provider. The default call remains
  `buildApp()` with no provider or exporter.
- Short-lived local/evaluation callers can call `await telemetry.shutdown()` in
  their owner `finally`; no new evaluation dataset/runner was added here.

The two-second bound limits waiting, not arbitrary underlying IO or the total
time needed to drain business jobs. `waitUntil` still shares the function's
deadline. A hard kill, invocation timeout, exporter failure or late export can
lose observations. Local tests do not prove hosted trace ingestion or delivery.

## Native observed example

A native Node 24 run used the real Anthropic SDK against the existing loopback
scripted server, a fresh synthetic SQLite database and a delayed batch span
processor with an in-memory exporter. It staged a property claim, then queued
confirmation through the real Slack worker. The mocked Slack sender failed once
and succeeded after the existing checkpoint retry.

The run verified one committed claim, two send attempts, four model generations,
two application usage rows and 14 completed observations. Actual worker flushes
exported the buffered observations. Synthetic private channel/thread/error
sentinels were absent from their attributes. The safe local artifact is ignored
`data/archive/stage3-lifecycle/native-slack-retry-trace.json`.

This example is not an ingested Langfuse UI trace or a real Slack delivery.
Its replay token counts are zero synthetic values, not live token measurements.

## Verification

Final checks on Node 24.14.1:

| Check | Result |
|---|---|
| TypeScript | Passed |
| Provider lifecycle tests | 7/7 |
| Route lifecycle tests | 4/4 |
| New worker tracing tests | 3/3 |
| Transport tests, both selectors | 6/6 |
| Full unit suite, each selector | 440/440 across 53 files |
| SQLite HTTP/WebSocket contracts, each selector | 19/19 |
| PostgreSQL integration, each selector | 43/43 |
| PostgreSQL HTTP/WebSocket contracts, each selector | 19/19 |
| Frozen SQLite/PostgreSQL replay, each selector | 28/28 |
| SQLite exact reply agreement between selectors | 28/28 |
| Native real-SDK loopback worker example | Passed |

Tests cover buffered exports, a still-usable warm provider after flush,
concurrent flushes, late rejection, provider throw/rejection/hang, bounded and
idempotent shutdown, Vercel registration failure, success/error HTTP responses,
and child-task completion before owner shutdown. Business checks cover a committed
claim surviving flush failure without requeue, generation/usage duplication or
duplicate send. Terminal fallback success/failure and stale leases retain their
existing queue contracts. Tests use memory exporters or controlled failures,
mocked `waitUntil`/Slack delivery and synthetic databases.

New ignored evidence destinations, preserving old reports:

- Test logs and native artifact: `data/archive/stage3-lifecycle/`.
- SQLite comparison: `data/evals/stage2/replay-comparison-eb88601b-4acd-42ec-a8fb-a6a2957d107e.json`.
- PostgreSQL replay: `data/evals/postgres-replay-legacy-33d24669-8a50-4e43-8dd8-21025bf2ffc5.json`
  and `data/evals/postgres-replay-langgraph-82a2db66-a245-4a8d-9738-50c0d4e7527d.json`.
- PostgreSQL/HTTP results: directories
  `data/postgres-tests/453bbce7-2c3b-4d3a-90bc-daa1af56a00f/` and
  `data/postgres-tests/4e6d6f95-a3e9-4c5a-8e10-58d2dfbfbc7f/`.

All PostgreSQL containers and SQLite HTTP servers used isolated disposable
fixtures and were stopped. No frozen cases, rubric, prior tracked reports,
proposal/usage persistence code, queue storage, database schema, authorization
rules or deployment configuration changed.

## Remaining work

Langfuse Cloud versus self-hosted and the approved telemetry destination remain
undecided. No service was created or telemetry sent externally. Category-specific
Stage 3 datasets, CI evaluation and a real Langfuse UI trace remain future work.

No push, deployment, Production/Preview access change, hosted database operation,
old Fly restart, paid model evaluation or real Slack send was performed. The
Stage 1 live report remains 9 pass, 1 partial, 2 fail. Scripted contracts and
in-memory observations do not establish live answer accuracy or hosted reliability.

## References

Checked on 28 November 2026:

- [Vercel waitUntil and function deadlines](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package#waituntil)
- [Fastify onClose ordering](https://fastify.dev/docs/latest/Reference/Hooks/#onclose)
- [Langfuse short-lived application flushing](https://langfuse.com/docs/observability/data-model#short-lived-applications)
- Installed `@opentelemetry/sdk-trace` 2.12.0 provider/types declarations for
  `forceFlush({ timeoutMillis })` and `shutdown()`.
