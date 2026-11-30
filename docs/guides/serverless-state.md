# Durable application state

Implemented locally on 22 November 2026. Hosted Preview acceptance and the
[Production cutover](../migrations/production-cutover-2026-11-23.md) completed on
23 November: Vercel/Supabase serves Production, real Slack replies work and
recurring recovery is active. Fly remains stopped. The verification counts
below describe the original local durable-state implementation; the cutover
record is authoritative for hosted status. Stage 1's Production RAG adds no new job
queue or confirmation path; its native model/cache acceptance is tracked in
[property documents](property-documents.md).

## Confirmations

`pending_proposals` contains one versioned proposal per account. It expires
after five minutes, using database time in PostgreSQL. The assistant reads the
version at the start of a user message. Confirmation/cancellation may act only
on that version; a newly staged action cannot be executed in the same turn.

PostgreSQL locks the proposal and deletes it in the same transaction as the
business writes. A failed transaction restores both the proposal and the data.
Two instances cannot confirm it twice. Nested account transactions use
savepoints so an existing username does not abort the rest of a batch.
Notifications and confirmation audit entries follow the outer commit.

New cleaner passwords are hashed before staging. Proposal payloads use
AES-256-GCM with a key derived from `SESSION_SECRET`; ciphertext is bound to
its account and proposal ID. Descriptions contain no generated passwords.

SQLite also persists proposals and consumes them atomically. Its async account
writes cannot share that transaction. Use PostgreSQL for confirmation recovery
after an interrupted action.

## Slack acknowledgement and recovery

The signed webhook filters unsupported events, commits a `slack_jobs` row, and
then returns 200. Failed storage returns an error so Slack can retry. Event IDs
deduplicate delivery across instances for seven days. Input and reply text are
encrypted; completed/dead jobs erase both, retaining only the deduplication row.

Workers claim ready rows with `FOR UPDATE SKIP LOCKED`, use a 180-second lease,
and serialize outstanding messages from one Slack user. They checkpoint the
assistant reply before sending it. Retrying a failed Slack send uses that reply
instead of running the assistant again. Stale workers cannot checkpoint replies.
A checkpoint extends a nearly expired lease to cover the outbound request.

The assistant uses at most six API round trips, a 20-second SDK timeout per
round, and no SDK retries. Slack HTTP sends have a 10-second timeout. Queue
retries wait 30, 60, 90, then 120 seconds, with at most five attempts. Exhausted
assistant failures produce a generic reply when Slack is reachable. Expired
jobs/proposals are cleaned during worker runs.

`@vercel/functions` is pinned to `3.11.3`. On Vercel, `waitUntil` registers
background work after acknowledgement and `attachDatabasePool` manages idle
PostgreSQL connections. Local shutdown can await tracked background tasks.
`waitUntil` is bounded by the function timeout; it is not a durable scheduler.

`GET /api/internal/slack/drain` processes at most two jobs. It requires
`Authorization: Bearer <CRON_SECRET>` and returns 503 when no secret is set,
401 for invalid authorization, or `{ "processed": 0 }` when no jobs are ready.
Configure a private recurring caller before accepting hosted production traffic.
Keep the bearer secret in the caller's secret store, never in a URL or Git.
A new signed Slack delivery also wakes the queue, including duplicate deliveries.

At deployment, verify a 300-second function budget for the selected plan, choose
and test a suitable recovery interval, and monitor queued/dead jobs. Do not
assume a free-plan daily schedule is timely enough for conversational retries.

Slack and PostgreSQL cannot commit one transaction together. A crash after Slack
accepts a reply but before recording completion can produce a duplicate reply.
Confirmed PostgreSQL business writes still consume the proposal transactionally.

## Browser updates

The vanilla client polls authenticated properties and leaderboard APIs every
ten seconds. A changed snapshot or recovered connection emits one refresh
event per page. Hidden tabs pause; returning to the page refreshes immediately.
API responses use `private, no-store`. No Supabase browser credentials or new
login flow are needed. The existing WebSocket endpoint remains for the local
baseline and contracts; the browser no longer depends on it.

## Configuration and verification

Use the same stable private `SESSION_SECRET` on every instance. PostgreSQL or
Vercel startup rejects a missing secret. Rotating it invalidates sessions and
prevents old state payloads from being decrypted. Drain jobs first or handle
them explicitly before rotation; do not silently rotate during a deployment.

Apply the versioned migrations for the intended application revision before starting it. They keep state in
the private `staycrew` schema, enable RLS, grant only the backend group access,
and deny Data API roles. See [the PostgreSQL guide](postgresql.md).

Verified locally:

- TypeScript and 297 unit tests, including turn binding, encrypted storage,
  fast acknowledgement, worker authorization, lifecycle registration, and
  browser polling/recovery.
- 35 real PostgreSQL integration tests, including confirmation by a separate
  Node process, competing confirmations, rollback, leases, reply checkpoint
  recovery, bounded retries, and private table access.
- 19 HTTP/WebSocket contracts on each runtime, 28/28 replay messages per
  database, Docker build, and no warning/error findings from local advisors.

Replay is scripted protocol coverage, not live model accuracy. Local lifecycle
tests do not certify hosted Vercel execution. Before cutover, test the preview
with real Slack, instance replacement, scheduled recovery, and hosted TLS/pooling.

References: [ADR 0005](../decisions/0005-serverless-state.md),
[Vercel function helpers](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package),
[Slack event delivery](https://docs.slack.dev/apis/events-api/).
