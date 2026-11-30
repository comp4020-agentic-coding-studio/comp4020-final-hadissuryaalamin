# 0003: Personal hosting on Vercel and Supabase

**Status:** accepted direction; implementation starts with the v1 baseline
**Date:** 22 November 2026

StayCrew will leave the course-owned repository, Fly deployment, database,
and credentials. The roadmap is [plan.md](../plans/plan.md); the ordered migration
and its acceptance checks are [migration.md](../plans/migration.md).

## Decision

Keep Node.js, TypeScript, Fastify, the vanilla frontend, Admin/Cleaner roles,
signed sessions, and shared business functions. Move hosting to Vercel and
persistence to Supabase PostgreSQL. AWS is deferred. Supabase Auth, RAG,
LangGraph, and Langfuse are subsequent work, not migration prerequisites.

Preserve the unchanged source at `v1.0` before replacing SQLite. Record
existing checks and a small assistant golden set first. Use isolated fixture
data for evaluations; production accounts and prompts never belong in eval
reports. Replay checks exercise the existing tool loop but do not measure a
model's ability to choose tools or answer questions. Record live model
results separately, including model, tokens, latency, and failures.

The production source is the Fly SQLite database. Use SQLite's online backup
API, validate the snapshot and relationships, and retain a private manifest
with the source label, checksum, size, and six table counts. A local database
or a successful fixture backup is not a production backup. Rehearse the
import before scheduling the final write pause and cutover.

## Constraints on the PostgreSQL implementation

- Replace synchronous SQLite queries and transactions with asynchronous
  PostgreSQL operations; do not disguise a connection-string-only change as
  a migration. Keep SQLite available for the preserved baseline and importer.
- Use versioned migrations, preserve explicit IDs and password hashes, and
  reset sequences after import. Reject normalized duplicate property names
  for remediation instead of silently discarding records.
- Use a small backend connection pool through Supabase transaction pooling.
  Do not depend on session-local database state or named prepared statements.
  Use a direct/session connection for migrations when required.
- Keep application tables in a private schema with backend-only privileges.
  Browser clients continue using the application's session-authenticated API.
- Serialize capacity checks and claim writes for the same cleaner inside one
  transaction, and retain database uniqueness for property ownership and
  cleaner slots. Test contention across independent connections, including two
  properties competing for a cleaner's last slot.
- Persist proposals and Slack processing state with owner, expiry, and
  idempotency checks. Hash account passwords before storing any durable
  proposal. Preserve explicit confirmation in a later user message.
- Replace detached Slack work with a supported execution lifecycle or durable
  worker. Replace process-local WebSockets with authenticated updates that
  work across function instances; verify refresh after reconnect.

Vercel preview deployment follows those changes and an isolated import.
Production cutover follows verified ownership, a final authoritative backup,
sign-in/role/claim/Slack checks, and a restore rehearsal. Keep the existing
course deployment operational until those gates pass.

## Technical references

Consulted on 22 November 2026; recheck before deployment:

- [Fastify on Vercel](https://vercel.com/docs/frameworks/backend/fastify)
- [Vercel function limits](https://vercel.com/docs/functions/limitations)
- [Supabase database connections](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Supabase changelog](https://supabase.com/changelog)

The next implementation milestone is the PostgreSQL schema/query conversion,
importer, and concurrency tests. No cloud resource is provisioned by this ADR.
