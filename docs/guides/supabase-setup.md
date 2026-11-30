# Hosted Supabase setup

Production cutover is complete; see the [release record](../migrations/production-cutover-2026-11-23.md).
The active application uses `staycrew_production`. The original Preview role
`staycrew_runtime` is now NOLOGIN and has no application access. The setup history
below does not authorize restoring its access to Production.

Updated on 23 November 2026. The Supabase account-backed tools are available and
the personal account connection is verified. A **new StayCrewV2 project** was
created after the owner explicitly accepted the US$0/month quote. The organization
was verified as Free before and after creation; no paid compute or add-ons were
requested. Both application migrations and the restricted runtime login are now
provisioned and verified. Transaction-pooler login and hosted application-state
checks now pass, including encrypted transport on both pooler connection legs
after the owner enabled SSL enforcement. The [Vercel preview setup](vercel-preview.md)
now has an approved Preview environment and a replacement READY Hobby deployment
in Sydney. The original build failed at startup because emitted JavaScript still
imported `.ts` files; the compiler setting is corrected and a compiled startup
regression check passes locally. Subsequent startup fixes enable Vercel's
documented ESM interoperability option and make the public CA statically traceable
into the runtime bundle. The entrypoint now exports a request handler that waits
for database/bootstrap readiness. Emitted-code checks and 21 local serverless
HTTP checks against the real Supabase database pass. The owner confirmed the
deployed login page, and Vercel logs show HTTP 200 for the page and stylesheet.
Admin sign-in and authenticated property/leaderboard reads now also pass on
Vercel, including repeated polling across instances. Deployed Cleaner login,
property creation, claims, and persistence after refresh are now verified.
Release persistence is also confirmed by a read-only database query. The
[hosted acceptance suite](../migrations/hosted-acceptance-2026-11-23.md) subsequently
passed 55 HTTP requests covering role boundaries, races, rank demotion, signed
Slack processing, and manual job recovery with stubs. Real providers, recurring
recovery, and owner import connectivity remain pending;
no production snapshot has been transferred. Local checks are recorded in
[the PostgreSQL guide](postgresql.md) and [durable state](serverless-state.md).

## Account and project

Existing organizations and projects were listed before creation. The only
organization was the owner's personal organization. Its existing project,
`hadissuryaalamin's Project` (`chololeghgxrvtfwvwxv`), was inactive and was left
unchanged. Use the new target below for subsequent setup; do not create a duplicate.

| Field | Verified value |
|---|---|
| Project | `StayCrewV2` |
| Project reference | `mjjpzokvfntkzamlcenk` |
| Dashboard | [StayCrewV2](https://supabase.com/dashboard/project/mjjpzokvfntkzamlcenk) |
| Organization | `hadissuryaalamin's Org` (`qnskgjfafeqccvpeolns`) |
| Plan and accepted quote | Free, US$0/month |
| Region | Sydney (`ap-southeast-2`) |
| Status | `ACTIVE_HEALTHY` |
| PostgreSQL | `17.12` (platform build `17.12.0.000`, GA) |
| Creation time | `2026-11-22T16:09:45.704159Z` (23 November in Sydney) |

After `get_project` confirmed readiness, the initial read-only inspection found no tables,
relations, or routines in `public`/`staycrew`, no `staycrew` schema, no
`staycrew_backend`/`staycrew_runtime` roles, and an empty migration history.
The application migrations below were subsequently applied to this verified empty
target. No production snapshot has been applied. Never record credentials in these docs.

The CLI fallback needs a privately configured scoped access token. The installed
CLI is `data/tooling/supabase/supabase.exe`, version 3.2.0. The earlier read-only
CLI project listing found no stored login; the verified connection above uses
the Supabase plugin, not a CLI login. Do not put tokens on command
arguments or in chat. Permission scopes depend on the actual operations; consult
the official token guide rather than requesting full-account access.

## Migrations and access

The two committed migrations are:

- `20261122101111_staycrew_initial.sql`: the six existing application tables.
- `20261122112245_serverless_state.sql`: proposals and Slack jobs.

Both SQL files were applied through the Supabase plugin after a hosted rehearsal
inside an explicitly rolled-back transaction created all eight tables with RLS.
The schema and backend role were confirmed absent after rollback and before the
real application. Hosted migration history now matches the two local versions.
The plugin initially assigned execution-time versions; after verifying each stored
SQL statement exactly matched its local file, only those two history version
values were aligned to the repository versions. The SQL was not reapplied.

The CLI remains an optional independent check after private authentication. Its
dry run should now report no pending migrations; do not reapply the files manually:

```powershell
$env:DO_NOT_TRACK = '1'
& data/tooling/supabase/supabase.exe db push --remote=mjjpzokvfntkzamlcenk --skip-vault --dry-run
& data/tooling/supabase/supabase.exe db push --remote=mjjpzokvfntkzamlcenk --skip-vault --yes
& data/tooling/supabase/supabase.exe migration list --remote=mjjpzokvfntkzamlcenk
& data/tooling/supabase/supabase.exe db advisors --remote=mjjpzokvfntkzamlcenk --type=all --level=warn --fail-on=error
```

These CLI commands target the recorded new project and have not been run against it.
They require CLI account/database access configured privately; plugin access
does not configure the CLI automatically. The SQL creates a private
`staycrew` schema. Keep it outside exposed Data API schemas. Supabase Auth,
Storage, Realtime, and pgvector are not needed for this stage.

`staycrew_runtime` was provisioned separately, inheriting `staycrew_backend` with
LOGIN and no ownership, superuser, bypass-RLS, replication, database creation, or
role creation privileges. It has DML access to all eight application tables and
cannot create objects in any existing schema. A random 256-bit password was
generated locally; only its SCRAM verifier was submitted to PostgreSQL. The private
password is in Git-ignored `data/supabase-setup/runtime.env`, never in these docs.
No application account password was changed. For another environment, the setup
SQL in [postgresql.md](postgresql.md) contains no password.

## Verification on 23 November 2026

The schema record is `data/supabase-setup/verification-2026-11-23.json`; the latest
combined result is `data/supabase-setup/hosted-acceptance-ssl-2026-11-23.json`
(both Git-ignored). SHA-256 checks confirm both hosted migration statements exactly
match their repository files. All eight tables were empty after those original
checks, before Preview bootstrap and owner-created test accounts/properties.

- All eight tables have RLS and one `backend_only` policy targeting
  `staycrew_backend`; all are owned by `postgres`, not the runtime login.
- `anon`, `authenticated`, and `service_role` have no schema usage, table DML,
  or sequence access to `staycrew`.
- A real Data API request using the project's publishable key and
  `Accept-Profile: staycrew` returned HTTP 406 / `PGRST106`, confirming the schema
  is outside the exposed API schemas.
- A transaction using `SET LOCAL ROLE staycrew_runtime` passed the application's
  privilege predicate and synthetic insert/read/update/delete checks. Table
  creation, table alteration, role creation, and schema creation were denied.
  The owner's temporary SET permission and all fixture rows were rolled back.
  A real runtime password login through the Transaction pooler subsequently
  passed `PostgresDatabase.assertRuntimePrivileges()` too.
- Hosted checks through the actual Transaction pooler passed: exactly one winner
  for competing property claims; no capacity overrun for competing requests;
  exactly one proposal confirmation from two independent Node.js processes;
  Slack job deduplication, exclusive leases, expiry/reclaim, encrypted reply
  checkpoint recovery, and stale-worker denial; all four DDL probes denied.
  Only synthetic fixtures were used and all eight tables were empty after cleanup.
  The final run after SSL enforcement also passed and requires upstream TLS:
  `node data/supabase-setup/verify-pooler.mjs --require-upstream-tls`.
  Its aggregate result is `data/supabase-setup/pooler-verification-1795372307279.json`.
- Security and health advisors returned no findings. Performance advisors reported
  four [unused indexes](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index)
  at INFO level on the new, empty database; none were removed without workload evidence.
- Typechecking, 297 unit tests, 35 isolated PostgreSQL integration tests, and
  19 HTTP/WebSocket contracts passed. The PostgreSQL suite also passed all 28
  golden-set replay messages. These application checks ran locally on disposable
  PostgreSQL 17.12, not through the hosted pooler.

The direct hostname has an AAAA record and no IPv4 A record. The local Node.js
connection could not resolve a usable direct address (`getaddrinfo ENOENT`).
The owner supplied the Transaction pooler endpoint from the Connect panel:
`aws-1-ap-southeast-2.pooler.supabase.com:6543`, with the dashboard's owner username
`postgres.mjjpzokvfntkzamlcenk`. Application tests instead used the verified custom
username `staycrew_runtime.mjjpzokvfntkzamlcenk` and database `postgres`.

Client-to-pooler TLS 1.3 passed certificate-chain and hostname verification using
the project CA downloaded by the owner. Its SHA-256 fingerprint is
`807025ad50d4ed219d2c9c7d299c004f824eb00cf7f65afef607d07b72e6cafa`.
The CA is copied to Git-ignored `data/supabase-setup/prod-ca-2021.pem` and supplied
through `DATABASE_CA_FILE`; `rejectUnauthorized` stays true. The verified
`DATABASE_URL` is saved only in `data/supabase-setup/runtime.env`.

The owner enabled **Enforce SSL on incoming connections** under Database Settings.
Fresh pooler connections now report `ssl=true` for the separate upstream connection
to PostgreSQL through `pg_stat_ssl`. All hosted checks were rerun successfully with
an explicit requirement that this upstream transport is encrypted. The app-facing
connection still verifies both the certificate chain and hostname against the CA.
See [SSL enforcement](https://supabase.com/docs/guides/platform/ssl-enforcement),
which covers both pooler connection legs. No certificate checks were disabled.
The owner Session pooler connection has since passed TLS, session persistence,
target export/restore, and importer refusal checks. The separate Production
runtime role also passed its hosted login and privilege checks. See the current
[Production handoff](production-cutover.md).

## Connection information

Get the endpoints from the [project's Connect panel](https://supabase.com/dashboard/project/mjjpzokvfntkzamlcenk?showConnect=true), rather than guessing a
pooler hostname. Keep two separate connections:

| Private setting | Account and connection |
|---|---|
| `IMPORT_DATABASE_URL` | Owner login, verified Session pooler for migrations/import on this IPv4 network |
| `DATABASE_URL` | Restricted runtime login through shared transaction pooling |
| `DATABASE_POOL_MAX` | Start with the implemented default of 2 |
| `DATABASE_CA_FILE` | Trusted project CA if required by the selected endpoint |
| `SESSION_SECRET` | Stable private value shared by all app instances |

The ignored CA path above is for local verification. Before a Vercel preview,
package the public CA with the backend and configure its deployed path; a local
ignored file is not available in a deployment automatically. Keep the synthetic
test session secret and stub flags separate from production configuration.

Verify that each connection belongs to the recorded project. Confirm the
username format for the runtime login with the actual pooler. Use verified TLS;
do not disable certificate checking to make a connection succeed. If the local
network cannot reach a direct IPv6 endpoint, resolve the connectivity method
before importing; do not substitute transaction pooling for import by accident.

## Hosted acceptance before data transfer

- [x] Confirm both migration versions in hosted history and all eight tables.
- [x] Confirm RLS and backend policies on all eight tables, no schema/table access
  for Data API roles, and no DDL/ownership capability for the runtime login.
- [x] Run the existing startup privilege check with the runtime connection.
- [x] Test the hosted transaction pooler using synthetic data, including competing
  claims, proposal confirmation on another process, and Slack job leases.
- [x] Re-run advisors and retain an aggregate verification record without passwords,
  account records, or message content.
- [x] Keep synthetic preview credentials and stub flags separate from production
  (`data/supabase-setup/preview-test.env` is separate from `runtime.env`).
- [x] Enable SSL enforcement and verify encrypted pooler-to-database transport.

The production snapshot remains in its approved local backup directory. This
setup did not upload that snapshot. The hosted destination above is recorded
and verified; a rehearsal transfer remains a separate step. Production cutover still needs
a fresh backup and the acceptance steps in [migration.md](../plans/migration.md).

Sources: [regions](https://supabase.com/docs/guides/platform/regions),
[scoped access tokens](https://supabase.com/docs/guides/platform/personal-access-tokens),
[connections](https://supabase.com/docs/guides/database/connecting-to-postgres),
[PostgreSQL roles](https://supabase.com/docs/guides/database/postgres/roles).
