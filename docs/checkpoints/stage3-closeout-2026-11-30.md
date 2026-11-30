# Stage 3 closeout: evaluation and tracing

Date: 30 November 2026 (Australia/Sydney).

Historical Preview closeout. The subsequent
[1 December Production release](../migrations/stage3-production-2026-12-01.md)
enables live telemetry and verifies retrieval ingestion plus a real Slack
model/tool/delivery trace. Production status is recorded there.

The original Stage 3 technical requirements are accepted within the isolated
synthetic Preview scope. Langfuse Cloud Hobby in Tokyo receives useful request,
model, tool, retrieval and delivery observations. Free category evaluations run
in CI. Controlled exporter failures do not repeat business work, and saved
Slack replies survive delivery failure and local process termination.
Production still runs Stage 2 with telemetry disabled.

## Requirements and evidence

| Requirement | Verified behavior and evidence |
|---|---|
| Web and Slack request traces | Hosted proposal, confirmation, cited SOP and simulated Slack checks; [four traces/23 observations](stage3-hosted-tracing-2026-11-30.md) read back through the Cloud API. |
| Direct SDK/model, tools and retrieval | Official OpenTelemetry provider and OTLP HTTP exporter; explicit direct Anthropic SDK instrumentation covers generations, numeric usage, latency, tool/retrieval and finalization spans. [Cloud ingestion](stage3-cloud-ingestion-2026-11-28.md). |
| Opt-in and safe metadata | Allowlisted metadata/outcome summaries by default; raw conversations, graph state, tool payloads, document text and credentials are excluded. Full synthetic IO is a separate explicit demo option. [Local setup](../guides/local-langfuse.md). |
| Telemetry failure isolation | Actual Vercel Preview requests succeed during real SDK exporter HTTP rejection and timeout; one claim and stable usage, as detailed below. |
| Serverless/worker lifecycle | Hosted background trace read-back; bounded flush; [failed-send recovery](stage3-hosted-delivery-retry-2026-11-30.md) and [bounded scheduled recovery](stage3-scheduled-recovery-2026-11-30.md). No claim of lossless telemetry after abrupt runtime termination. |
| Category evaluation | Separate versioned dataset: database 7/7, claims 14/14, manual 4/4, refusal 11/11 per selector, 36/36 exact reply pairs. [Dataset and report guide](../../evals/stage3/README.md). |
| Existing golden set preserved | Original cases, rubric and historical live reports unchanged; scripted evaluation is not a live-model accuracy measurement. |
| Free CI | Both selectors, isolated database fixtures and scripted SDK replay; no Production credentials, paid model calls or real Slack sends. |
| Readable example and screenshot | [Observed outcomes](stage3-readable-outcomes-2026-11-30.md), [trace reading guide](../guides/local-langfuse.md#reading-the-new-trace) and owner-provided screenshot in the README. API verification of newer labels is complete; a newer UI screenshot is optional. |

## Hosted exporter failure acceptance

A separate source-only fault package ran on protected Vercel Preview in Sydney.
It kept the real SDK exporter and production timeout configuration, replacing
only that package's destination with its own loopback collector and fixed
synthetic authorization headers. The collector never received real Langfuse
credentials, logged payloads or forwarded traffic to Cloud. Normal packaging
and application source retain the normal Cloud exporter.

The collector returned HTTP 400 for proposal/status exports and stalled a
claim-confirmation export to exercise the SDK timeout. Vercel runtime logs
independently recorded `rejected`, `timeout`, `rejected`, each with
`syntheticHeadersOnly=true`.

| Request | Result |
|---|---|
| Unauthenticated request / Cleaner admin action | 401 / 403 |
| Web claim proposal during exporter rejection | HTTP 200, 1,023 ms; proposal stored, no claim, one usage row |
| Separate confirmation during exporter timeout | HTTP 200, 201 ms; one claim, proposal consumed, two usage rows |
| Signed synthetic Slack status event | HTTP 200 acknowledgment; completed on attempt 1, saved input/reply erased, three usage rows total |

Counts remained stable after additional waits. HTTP latency above measures the
application response, not exporter completion: trace export runs in the
background. These checks establish isolation from the controlled failures,
not behavior during every kind of Langfuse service outage.

The acceptance package expired at 11:50:12 UTC on 30 November and rejects new
work after expiry. Its temporary access was revoked and the ordinary Preview
alias restored. The expired deployment remains in deployment history. Existing
branch-only Preview environment values and Production aliases were unchanged.

The hosted package was built from `a67c4a7` plus the recorded working tree.
Later per-run rehearsal cleanup and the redundant inherited-exporter-config
guard are covered by local checks and final branch CI; they are not described
as a redeployment of that already expired package. Package manifests retain
the actual file hashes.

## Crash recovery and cleanup

The hardened local rehearsal terminates only its freshly spawned application
child with `SIGKILL` after the real encrypted-reply checkpoint. A different
child starts, an early drain processes zero jobs, and recovery waits the real
180-second lease (179,587 ms remaining in this run). Attempt 2 reuses the reply
with zero additional model calls, claims or usage. It passes 15 HTTP checks in
LangGraph mode. No Vercel process is terminated by this test.

Normal and exporter-fault local rehearsals each pass 14 HTTP checks and six
usage rows per selector. Each variant now creates its own nonce-named Cleaner
with an in-memory password. Cleanup verifies the generated ID and username,
then deletes only that actor's rows and exact event IDs. Hosted acceptance
likewise used and removed its own account.

Final independent database checks confirm four original users, 31 fictional SOP
chunks, two original picks and zero proposals, jobs or assistant usage. There
is no probe Cron job, temporary probe Vault secret or queued HTTP request.
Account sequences legitimately advance; they are not reset.

## Validation and retained receipts

Local checks pass: TypeScript, 498 unit tests per selector, 43 PostgreSQL
contracts and 19 running-server HTTP contracts per selector, plus the complete
36-message category evaluation. No paid API calls or real Slack sends occurred.
The final push's CI status is recorded on the branch check, separately from
earlier GitHub runs linked in historical checkpoints.

Private receipts remain under ignored `data/` and must not be committed:

- `data/stage3-preview/closeout/`: hosted smoke report, runtime fault logs,
  package review, local unit/database/evaluation logs and final review.
- `data/stage3-preview/rehearsal-afcf2e8c-7d01-4908-a151-c16d13ab4301/report.json`:
  hardened local process termination and recovery.
- `data/stage3-preview/rehearsal-f72feda9-39fe-4402-a978-8101561f62c8/report.json`:
  hardened normal regression, both selectors.
- `data/stage3-preview/rehearsal-61fac20b-3175-4a15-9324-defd9861c976/report.json`:
  hardened exporter-fault regression, both selectors.
- `data/evals/stage3/evaluation-6bf8dcd3-1a2b-44f8-9576-6ac48d431714.json`:
  local category evaluation and source provenance.

## Owner actions and operational limits

No manual setup is required to complete this technical Preview acceptance.
The owner may optionally open the latest synthetic failed-delivery/recovery
trace in Langfuse and capture a newer Tree screenshot using their signed-in
account. The original screenshot already satisfies the initial deliverable.

A Production release requires a separate owner decision. It must include
explicit Production configuration/credential scope, the scheduler and Slack
ownership decision, acceptance/rollback, and retirement of the historical
main-only Fly deploy hook before main publication. This closeout does not
authorize merging, Production deployment or restarting Fly.

Permanent unattended recovery, real Slack delivery, live paid model-quality
evaluation and actual Vercel forced termination remain outside the evidence.
The local kill test does not prove telemetry survives abrupt exit. A Slack
send accepted before its completion checkpoint can still have an ambiguous
delivery result; exactly-once external delivery is not claimed. These are
documented boundaries, not hidden manual tasks or Stage 4 work.
