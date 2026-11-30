# PostgreSQL database milestone — 22 November 2026

**Result:** schema, one-time SQLite importer, and application PostgreSQL runtime
support are implemented and verified locally. Production remains on Fly/SQLite.

The app selects PostgreSQL through private `DATABASE_URL`, keeping the vanilla
frontend, Admin/Cleaner login, signed cookies, ranking, confirmation flow, and
Slack mappings. Async queries/transactions serve existing routes, assistant
tools, auth/bootstrap, usage, and audit lookups. SQLite remains runnable for
comparison and backup tooling.

## Implementation

- Migration `20261122101111_staycrew_initial.sql`: six private tables, identity
  IDs, foreign keys, slot/name/Slack uniqueness, indexes, RLS, and a backend-only
  permission group. Supabase Auth and pgvector are not introduced.
- `pg` and `@types/pg` pinned to `8.23.1`; small pool, verified remote TLS,
  unnamed statements, and one client per transaction.
- App startup rejects owner/superuser/bypass-RLS/DDL-capable connections.
- Import verifies the manifest, requires an empty target, compares every field,
  and restarts identity sequences transactionally, preserving deleted-ID marks.
- Claims lock the cleaner before reading capacity and choosing a slot. Property
  uniqueness arbitrates different-cleaner races. Rank changes and review batches
  lock cleaners and trim excess picks in the same transaction.
- PostgreSQL broadcasts follow commit. A proposal is consumed before async
  execution, preventing duplicate concurrent confirmations within one process.
  Durable consumption across instances is the next milestone.
- Constraint failures receive legible responses and role guards are preserved.
  Typechecking rejects syntax unsupported by Node's native TypeScript stripping.

## Production-data rehearsal

Source: the [authoritative Fly snapshot](../backups/fly-v1-2026-11-22.md).
SHA-256: `b7e7c654a51f17d7b57641865ca64bb76b4fa8f8ee51f8e2c102bdd6a6ef9e67`.

At **21:32:30 AEDT** (`2026-11-22T10:32:30.610Z`), the real snapshot was imported
into local PostgreSQL **17.12**, bound to loopback with tmpfs storage. The
database/container was removed after verification.

| Table | Imported and verified rows |
|---|---:|
| users | 6 |
| cleaners | 5 |
| reviews | 23 |
| properties | 41 |
| picks | 15 |
| assistant_usage | 99 |

All **189 rows**, all fields, and five identity sequences were verified.
Leaderboard, property ownership, review/usage summaries, and all five cleaner
profiles matched SQLite. The existing Admin credential authenticated through
the PostgreSQL repository. The runtime role was unprivileged and the source
checksum remained unchanged. The private report is
`data/backups/fly-v1-20261122T045433Z/postgres-rehearsal.json`.

## Validation

| Check | Result |
|---|---|
| TypeScript and unit suite | 291 tests passed |
| Real PostgreSQL integration suite | 23 tests passed |
| HTTP/WebSocket contracts, PostgreSQL runtime | 19 passed |
| HTTP/WebSocket contracts, built SQLite app image | 19 passed |
| Golden set, SQLite and PostgreSQL | 28/28 messages passed per backend |
| Supabase CLI 3.2.0 apply/list | Version recorded; second push up to date |
| Local advisors with Supabase API roles | No warning/error findings |
| Docker image build | Passed; Node.js 24.22.3 runtime |

Replay uses scripted model responses; these figures are not model accuracy.
The v1 baseline was not overwritten. Current private reports are
`data/evals/sqlite-after-pg-migration.json`, `data/evals/postgres-replay.json`,
and JSON results under `data/postgres-tests/`. Test fixtures are synthetic;
production account records stay in the approved backup directory.

## Remaining work

No hosted Supabase project, hosted pooler/TLS verification, Vercel deployment,
hosted production data transfer, live Claude eval, or Slack webhook change has
been performed. Validate the selected hosted database separately. Durable
proposals, Slack event state/background replies, and updates across instances
still precede deployment. Cutover needs a fresh backup, private credentials,
and the acceptance checks in [migration.md](../plans/migration.md).

See [the operating guide](../guides/postgresql.md) and [ADR 0004](../decisions/0004-postgresql-migration.md).
