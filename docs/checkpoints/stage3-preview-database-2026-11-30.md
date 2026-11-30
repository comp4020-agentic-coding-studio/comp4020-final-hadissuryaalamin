# Stage 3 checkpoint: isolated Preview database

Date: 30 November 2026 (Australia/Sydney).

This records the fresh database setup. Subsequent
[fixture/model preparation](stage3-preview-fixture-driver-2026-11-30.md)
loaded synthetic data; the earlier empty-table checks below describe the
database before that seed.

## Scope and ownership

The owner confirmed `hadissuryaalamin's Org` and explicitly accepted the
US$0/month Supabase project quote. The new database is isolated from the live
application. Organization metadata verified Free before and after creation.
No paid compute, branch, add-on, upgrade or Vercel deployment was requested.

| Field | Value |
| --- | --- |
| Project | `StayCrewV2 Stage3 Preview` |
| Reference | `pkfgxqnjozfjkfzsflpo` |
| Dashboard | [Stage 3 Preview](https://supabase.com/dashboard/project/pkfgxqnjozfjkfzsflpo) |
| Organization | `hadissuryaalamin's Org` (`qnskgjfafeqccvpeolns`) |
| Quote and plan | US$0/month, Free |
| Region | Sydney, `ap-southeast-2` |
| Readiness | `ACTIVE_HEALTHY` |
| PostgreSQL | 17.12, platform build `17.12.0.002` |
| Runtime role | `staycrew_stage3_preview` |

Keep Production project `mjjpzokvfntkzamlcenk` and the unrelated paused project
`chololeghgxrvtfwvwxv` outside this setup. Neither received a SQL query or
configuration change in this checkpoint. The retired Preview login on
Production remains retired.

The owner also requested preserving the future client migration plan. The
[roadmap](../plans/plan.md) now records the preference for a separate client-owned
installation while retaining the personal learning project. This does not
authorize a client transfer or any change to the current application model.

## Provisioned schema and login

The new target was verified empty before writes: no `staycrew` schema,
application tables, backend/runtime roles or migration history. The four
existing SQL files were then applied unchanged, in order:

1. `20261122101111_staycrew_initial.sql`
2. `20261122112245_serverless_state.sql`
3. `20261123182404_property_documents.sql`
4. `20261124054817_general_cleaner_sops.sql`

All four hosted statement SHA-256 hashes match the source files. The MCP
applier assigned execution-time history versions; after content verification,
those four history records were aligned to the repository versions and names
without replaying DDL. Runtime login provisioning is environment-specific and
is kept outside application migration history.

`staycrew_stage3_preview` inherits `staycrew_backend` and has LOGIN, without
superuser, role creation, database creation, replication, ownership or RLS
bypass. It cannot create objects in any existing schema. Its random 256-bit
password stays in ignored `data/stage3-preview-db/runtime.env`; only its SCRAM
verifier was submitted for provisioning. No credential is stored in these docs
or application migration files.

## Verified boundaries

- Nine application tables exist with RLS and policies for `staycrew_backend`.
- The runtime role has SELECT/INSERT/UPDATE/DELETE on the eight business/state
  tables. `doc_chunks` permits SELECT only, not content writes.
- `anon`, `authenticated` and `service_role` have no application schema/table
  access. The runtime owns none of the application tables.
- All nine tables are empty. No application account, document corpus, uploaded
  content, Production snapshot or persistent synthetic fixture has been seeded.
- Security and health advisors returned no findings. Performance advisors
  report seven INFO-level [unused indexes](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index)
  on the new database; no index was removed without workload evidence.

These are hosted catalog/advisor checks. The connection checks below also
use the actual application database class, but do not constitute web/Slack
acceptance. No application runtime code changed, so the existing GitHub CI
result remains the source-code evidence.

## Pooler connection and strict TLS acceptance

An owner-side SQL probe could not `SET ROLE staycrew_stage3_preview` through
the MCP session. No additional role membership was granted to work around
that restriction. The probe stopped before synthetic DML; all tables remain
empty.

The project's direct endpoint has an IPv6 AAAA record. A local connection with
the actual application database class failed with `ENOENT` before login, so
neither password authentication nor TLS was established by that attempt.
No password, connection URL or driver exception body was printed.

The owner supplied the project's Transaction pooler endpoint from
[Connect](https://supabase.com/dashboard/project/pkfgxqnjozfjkfzsflpo?showConnect=true):
`aws-1-ap-southeast-2.pooler.supabase.com:6543`, database `postgres`.
The application check used `staycrew_stage3_preview.pkfgxqnjozfjkfzsflpo`,
not the owner login shown in the dashboard's template. No owner password
was provided or needed. The Supabase plugin exposes no pooler metadata
operation, so the endpoint was confirmed by the owner rather than inferred.

The private operator check uses the actual `PostgresDatabase` class and
rejects the Production/paused targets. The first pooler run passed:

- Actual restricted-password authentication and the startup privilege predicate.
- Client TLS 1.3 with certificate-chain and hostname verification enabled.
- Synthetic insert/read/update/delete and a complete rollback; all nine tables
  remain empty afterward.
- Runtime table creation and document-content deletion both reject with
  PostgreSQL `42501`.

The check saved an ignored `data/stage3-preview-db/connection.env` without
printing its credential. Its receipt reports `upstreamEncrypted: false` from
`pg_stat_ssl`, so this is not complete TLS acceptance. The owner was asked
to enable **Enforce SSL on incoming connections** in the new project's
[Database Settings](https://supabase.com/dashboard/project/pkfgxqnjozfjkfzsflpo/database/settings).
[Supabase documents](https://supabase.com/docs/guides/platform/ssl-enforcement)
that this controls both pooler legs. The plugin has no SSL configuration tool,
and local CLI access is not configured. No Production setting was changed.

The owner enabled and saved SSL enforcement on the new project. A fresh
`--require-upstream-tls` run at `2026-11-29T22:04:41.850Z` (30 November in
Sydney) passed with both `clientVerified: true` and `upstreamEncrypted: true`.
It also passed the startup privilege predicate, synthetic DML, denied DDL and
document writes, and final empty-table checks after rollback. This closes the
database connection/TLS acceptance gap. It does not certify Vercel execution
or Langfuse delivery from a hosted function.

The strict receipt is
`data/stage3-preview-db/runtime-check-3a5d3c16-28dd-4c3f-8653-c227c836ad7f.json`; the exact
generated filename is recorded in the private setup receipt. Earlier direct
and pre-enforcement pooler receipts are preserved, rather than overwritten.

Private preparation, password/verifier files and aggregate receipts are under
ignored `data/stage3-preview-db/`. Do not publish this directory. Fresh fixture
credentials, synthetic data, a reviewed scripted-model driver and Preview
deployment remain subsequent work. No Production variable, Fly runtime, real
Slack message or paid model call was involved.
