# Stage 3 checkpoint: temporary detailed synthetic input/output

Date: 30 November 2026 (Australia/Sydney).

## Request and result

The owner explicitly requested complete visible input/output for the learning
demo, followed by a return to the earlier policy after understanding it.
`pnpm trace:stage3 --show-demo-io` now exports logical input/output for every
node in the fixed synthetic claim/delivery-retry scenario. Both variants
completed; independent Cloud API read-back verified 17 complete input/output
pairs per trace. The actual fixture arguments and replies are readable.

No flag is written into the private env file or application configuration.
The command's default remains metadata/outcome-only. Existing historical
traces are preserved. Cloud retention/deletion is separate from disabling
future capture; no traces were deleted.

## Implementation and boundary

- The telemetry factory accepts an explicit synthetic IO capability, and
  requires a trusted synthetic root before `recordDemoIO` can record data.
  Child spans inherit eligibility and cannot elevate a non-synthetic parent.
- Request, model, tool, finalization, worker and delivery hooks supply explicit
  logical inputs/results. They never pass a context, client, environment or
  whole graph state into capture.
- The serializer clones snapshots immediately, redacts credential fields,
  known runtime secrets and common token/connection-string patterns, and bounds
  each snapshot to 200,000 serialized characters. Exceptions and serialization
  failures cannot alter or replay business work.
- Existing enum output summaries remain alongside detailed results, e.g.
  `{ "summary": { "outcome": "claim_created" }, "result": "Claimed Unit 4." }`.
- Ordinary application startup supplies no capture capability. The env file,
  Production and default telemetry policy remain unchanged. There are no new
  dependencies or database schema/rule changes.

The starting HEAD and directly verified `origin/main` both remained
`7424519dd0dcabab4d6fbf4a0eace477783ebab7`. Existing Stage 3 changes were
preserved. No commit, push or deployment occurred.

## Verification

| Check | Result |
| --- | --- |
| TypeScript | Passed |
| Unit tests | 477/477 in 57 files per selector |
| HTTP/WebSocket contracts | 19/19 per selector |
| Isolated PostgreSQL/CPU category evaluation | 36/36 per selector; 36/36 exact reply pairs |
| Detailed synthetic Cloud export | Accepted for both selectors |
| Observations API v2 | 17/17 complete input/output pairs per trace |

Seven focused unit tests cover default-off behavior, synthetic-root eligibility,
point-in-time snapshots, output-summary preservation, credential redaction,
oversized values, serialization failure and unreadable root metadata. An
additional real loopback-exporter integration test checks all 34 IO pairs across
both variants. Existing default-mode tests continue to assert that raw messages
and tool contents are absent without the capability.

Cloud read-back checked actual `property_id: 4`, both user prompts, the actual
`Claimed Unit 4.` result, complete model request/response fields and three
simulated delivery attempts. The retry retained `reusedReply: true`. Neither
project key nor the synthetic model authentication token appeared in the
observation data. There were zero paid model calls and zero real Slack calls.
Both disposable HTTP apps and the evaluation's PostgreSQL container stopped.

## Evidence

New ignored evidence paths; no earlier receipts were overwritten:

- Transport: `data/stage3-cloud/smoke-8d6b5cd3-32fd-4256-ac22-bc24bfde1894.json`.
- Cloud review: `data/archive/stage3-debug-io/cloud-review-db7f6cfd-f3a3-4bfd-b04d-a53f1c25fd9c.json`.
- Category evaluation: `data/evals/stage3/evaluation-06de4a24-4197-4554-b3d5-d5d3c98b65ae.json`.
- Unit, HTTP, category and Cloud command logs: `data/archive/stage3-debug-io/`.

The [local guide](../guides/local-langfuse.md#temporary-full-synthetic-preview-mode)
describes each node's input/output and the command to stop future detailed
capture. Trace links remain in private receipts rather than repository docs.

## Limits

The latest detailed trace's browser UI has not been visually reviewed; fields
were verified independently through the Cloud API. The demo remains scripted,
with a fake Slack sender and deliberately failed confirmation delivery. It is
not evidence of live model quality, real Slack delivery, Production tracing or
Vercel termination behavior. The prior live result remains 9 pass, 1 partial,
2 fail. Actual GitHub CI execution and any hosted rollout remain separate work.
