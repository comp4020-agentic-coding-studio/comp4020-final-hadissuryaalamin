# 0005: Durable confirmations, Slack jobs, and browser refresh

**Status:** implemented and verified locally; hosted acceptance pending
**Date:** 22 November 2026

Persist proposals and Slack jobs in the private application database. Keep the
existing login and role guards. Proposals expire after five minutes, have an
opaque version, and are consumed with their PostgreSQL business writes in one
transaction. Bind assistant confirmation to the proposal read at request start;
a model cannot propose and execute a new action in the same message.

Hash new-account passwords before staging them. Encrypt proposal payloads and
Slack input/reply text using authenticated encryption derived from the stable
SESSION_SECRET. Do not log message text, proposal payloads, or raw errors.

Commit a Slack event before acknowledging it. Workers claim jobs with a lease
and SKIP LOCKED, checkpoint replies before sending, and retain completed event
IDs for seven days. Retry a bounded number of times. A protected drain endpoint
allows recovery after a killed instance. Use Vercel waitUntil for post-response
execution, and track local tasks for shutdown. Hosted scheduling is configured
and verified during deployment. Slack does not offer a transactional send with
our database: a crash after an accepted reply but before recording success can
produce a duplicate reply. Do not claim exactly-once external delivery.

Use authenticated polling to refresh existing API data across instances, without
exposing database credentials or introducing Supabase Auth. Keep the legacy
WebSocket endpoint for the preserved server/contract tests. Browser polling does
not require a WebSocket server on Vercel.

SQLite remains the legacy comparison backend. Its proposal consumption is
atomic, but asynchronous account writes cannot share that SQLite transaction;
the PostgreSQL runtime is required for transactional confirmation recovery.

References: [Vercel waitUntil](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package#waituntil),
[PostgreSQL queue locking](https://www.postgresql.org/docs/17/sql-select.html#SQL-FOR-UPDATE-SHARE),
[Slack event delivery](https://docs.slack.dev/apis/events-api/).
