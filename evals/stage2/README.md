# Stage 2 orchestration comparison — 26 November 2026

This records Stage 2's local acceptance before the subsequent
[Production release](../../docs/migrations/stage2-production-2026-11-26.md).
The Stage 1 loop remains the checked-in default; Production explicitly selects
LangGraph. Both implementations enter through `runAssistant` and share prompt
assembly, SDK settings, proposal capture, business tools, retrieval, answer/source
validation, usage persistence and local development diagnostics. Web and Slack
interfaces are unchanged. See [ADR 0010](../../docs/decisions/0010-langgraph-orchestration.md).

## Selecting the implementation

Set a backend environment variable before starting the local app:

```powershell
$env:ASSISTANT_ORCHESTRATION = 'langgraph'
node src/server.ts
```

Use `legacy` or unset the variable for Stage 1. Existing private provider and
isolated database settings still apply. Manual messages to the real provider
incur charges; no live provider is needed for the scripted comparison below.
The selector cannot be supplied through chat, history, documents or tool inputs.
Unknown values reject before model calls. There is no automatic replay of failed
graph requests through the legacy implementation. Switch configuration for
subsequent requests to fall back; a confirmed write can already have committed
before a later model response fails.

## Free comparison

```sh
pnpm eval:stage2
# Or, without a pnpm shell shim:
node evals/stage2/run_comparison.ts
```

The runner always uses loopback scripted Anthropic responses, never paid live
mode. It runs the unchanged 22-scenario / 28-message golden set twice with fresh
synthetic SQLite fixtures. Each turn checks exact business state, proposal
ownership, protected account/review/property rows and one completed usage record.
It additionally compares reply text exactly. The saved v1 rubric/reports are
unchanged. Run order is legacy then graph; timings are not a controlled benchmark.

Each run defaults to a unique ignored `data/evals/stage2/` report. An explicit
`--output <new-path.json>` also uses exclusive writes and refuses overwrites.
Reports record the pre-commit HEAD, dirty-tree status and hashes of named runtime,
fixture and runner inputs, so a dirty source tree is not represented as committed.

| Measurement | Legacy | LangGraph |
|---|---:|---:|
| SQLite scripted contracts | 28/28 | 28/28 |
| PostgreSQL scripted contracts | 28/28 | 28/28 |
| Exact reply agreement per database | 28/28 | 28/28 |
| SQLite local median / p95 | 3 / 5 ms | 6 / 9 ms |
| PostgreSQL local median / p95 | 9 / 18 ms | 12 / 19 ms |
| Live model accuracy | Not measured | Not measured |
| Live tokens / cost | Not measured | Not measured |

Evidence: [SQLite comparison](replay-comparison-2026-11-26.json) and
[PostgreSQL comparison](postgres-comparison-2026-11-26.json). The PostgreSQL
summary references hashed, ignored synthetic raw reports from separate disposable
databases; no connection files or credentials are included. It verifies 43
database tests, 19 HTTP/WebSocket contracts and 29/29 retrieval checks per selector.
New PostgreSQL replay reports also use unique names to preserve subsequent runs.

## Verification and limits

TypeScript and the full unit suite (389 tests in 47 files) pass under each
selector with four workers. SQLite HTTP/WebSocket contracts pass 19/19 per
selector, including both shipped invariants. Source/transport
tests exercise the real web route and Slack worker with mocked provider/retrieval
responses: authenticated source metadata is unchanged, and a failed Slack send
reuses its encrypted reply checkpoint without repeating model calls or usage.
Tests cover partial usage on model/callback failure, generic public errors,
development-only diagnostics, six-call exhaustion, current-turn citations,
role scope and proposal-version guards.

An initial concurrent matrix overloaded first graph imports and hit the test
harness's five-second timeout. The bounded-worker run passed without changing
application timeouts or retries. This is a test-run limitation, not hosted cold
start acceptance. SQLite HTTP contracts and PostgreSQL contracts use disposable
fixtures and stubs, not Production data or actual Slack delivery.

Scripted pass rates establish protocol/state contracts, not model tool selection,
semantic correctness, live latency, token efficiency or comprehensive injection
resistance. The explicit-yes interpretation is still prompt-directed; server
execution is bound to the captured database proposal. A valid citation alone
does not prove every generated claim. Stage 1's original live report remains
9 pass, 1 partial, 2 fail; later manual observations do not replace a full recheck.

No hosted deployment or database mutation, old Fly restart, Preview permission
change, Langfuse integration or paid evaluation was performed. A paid comparison
requires a new approved scope and budget.

The subsequent Production release uses the same assistant implementation, with
390 unit tests per selector after the local-sandbox regression test was added.
Its separate release record above documents activation and verification limits;
it does not replace or overwrite these comparison reports.
