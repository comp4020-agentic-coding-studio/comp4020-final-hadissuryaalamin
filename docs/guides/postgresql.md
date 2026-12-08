# PostgreSQL development and import

Production now runs on Vercel with the independently owned Supabase PostgreSQL
database in Sydney, through the restricted `staycrew_production` role. The
[final cutover record](../migrations/production-cutover-2026-11-23.md) documents the
189-row import, private Admin password, source parity, export/restore and live
integrations. Both pooler TLS legs are verified with SSL enforcement enabled.

Without `DATABASE_URL`, SQLite remains available for v1 comparison. The original
Fly machine and volume are retained, stopped and cordoned. The old hosted
Preview database role is disabled; use an isolated database for development.

On 30 November 2026, the owner approved a separate Free project for Stage 3:
`StayCrewV2 Stage3 Preview`. Its schema and restricted runtime role are
provisioned. Restricted pooler login, rollback-only DML and both TLS legs passed
after SSL enforcement was enabled on the new project. Use the
[Preview database checkpoint](../checkpoints/stage3-preview-database-2026-11-30.md)
for this target; the older Production setup commands below do not target it.

## Verify locally

Install locked dependencies with pnpm 11.9 and use Node.js 24. Start Docker
Desktop, then run:

```sh
pnpm install --frozen-lockfile
pnpm check:postgres
```

This provisions the pinned pgvector 0.8.2 / PostgreSQL 17 image, applies migrations to a new
database, and runs migration, security, concurrency, assistant, and full
HTTP/WebSocket contracts. Fixtures are synthetic. The database lives in tmpfs,
binds only to loopback, and is removed afterward. Temporary credentials and
JSON reports live under ignored `data/postgres-tests/`; credentials are never
passed on process arguments.

The suite runs all 28 golden-set messages on PostgreSQL and saves a new
`data/evals/postgres-replay-<implementation>-<uuid>.json`. Replay uses scripted tool choices, not live
model accuracy. `pnpm check` still checks TypeScript, all unit tests, and the
existing running-server contracts. See `evals/README.md` for disposable SQLite
server settings. On Windows, use `pnpm.cmd` if PowerShell blocks `pnpm.ps1`.

## Apply versioned migrations

Stage 1 adds `20261123182404_property_documents.sql`: pgvector in `extensions`
and private `staycrew.doc_chunks`, with backend SELECT only.
`20261124054817_general_cleaner_sops.sql` adds general SOPs through nullable
property IDs and a partial unique source/chunk index. Existing property rows
are not converted to general content. Apply these through an
owner connection after review. Both migrations were applied to Production on
25 November with 31 general chunks; see the [release record](../migrations/stage1-production-2026-11-25.md).
Ingestion uses explicit `RAG_DATABASE_URL`, separate
from the restricted app `DATABASE_URL`. See [property documents](property-documents.md)
for content mappings, scope, CPU model cache, evaluation and release gates.

The initial migration is
`supabase/migrations/20261122101111_staycrew_initial.sql`. Supabase CLI **3.2.0**
was used to create, apply, list, and inspect it. Check commands with `--help`;
v3 uses `--remote` rather than the older `--db-url` flags.

After configuring the intended owner account privately:

```sh
supabase db push --remote="PROJECT_REF" --skip-vault --dry-run
supabase db push --remote="PROJECT_REF" --skip-vault --yes
supabase migration list --remote="PROJECT_REF"
supabase db advisors --remote="PROJECT_REF" --type=all --level=warn --fail-on=error
```

Replace `PROJECT_REF` with `mjjpzokvfntkzamlcenk`, the independently owned target
recorded in [the hosted setup checklist](supabase-setup.md). Keep CLI access tokens scoped and database
passwords private, never on command arguments or in Git. The test harness
applies the same SQL directly to isolated fixture databases. Separate CLI
verification confirmed the official migration history and an idempotent push.

`supabase/config.toml` configures local database-only development: Data API,
Supabase Auth, and unused services are disabled locally. Hosted settings must
be configured separately. Keep `staycrew` out of exposed API schemas.

### Stocktake and Delivery release, 8 December 2026

Hosted rollout is pending. Use the same hosted project for all four steps.

1. With the owner connection, dry-run `supabase db push` using the hosted
   commands above. Review the eight migrations from
   `20261208090000_tool_access.sql` through `20261208160000_stock_item_import_key.sql`,
   then apply them, confirm the migration list, and run `supabase db advisors`.
   The migrations are additive and can run while the previous app is live.
   [Supabase CLI reference](https://supabase.com/docs/reference/cli/supabase-db-push)
2. Deploy the application to Vercel after the database checks pass.
3. Set `DATABASE_URL` privately to the restricted runtime connection for that
   hosted database. From the release checkout, run `pnpm stock:import` and
   verify that both Stock and Capital Linen items appear in the Catalogue.
4. In the Admin **Cleaners** page, turn on **SR Buddy** for the approved
   cleaners. Verify that a granted cleaner sees Stocktake and Delivery on
   the Tools page.

Deploying before the migrations leaves Stocktake and Delivery without its
tables, and the Admin Cleaners list returns an error when it reads the missing
`tool_access` table. The Tools page still opens with role-based tools, while
grant-based access is unavailable. Running the importer before the migrations
fails, and granting access before the import gives SR Buddies an empty
catalogue.

## Separate runtime and owner access

The migration creates the private `staycrew` schema and `staycrew_backend`
NOLOGIN group, granting only schema usage, table DML, and sequence usage/select.
RLS policies restrict access to that backend group. Data API roles get no access.

An owner provisions a separate runtime login:

```sql
create role staycrew_runtime login nosuperuser nocreatedb nocreaterole nobypassrls;
grant staycrew_backend to staycrew_runtime;
```

Set its strong password privately, for example with psql's `\password` prompt.
Do not commit password-bearing SQL. Use this login for `DATABASE_URL`; app
startup rejects owner credentials. Application Admin/Cleaner accounts are
separate from this PostgreSQL login.

Use transaction pooling for the hosted runtime and the verified owner Session pooler connection
for schema migration/import. Configure values privately:

| Setting | Purpose |
|---|---|
| `DATABASE_URL` | Runtime connection using the non-owner login |
| `IMPORT_DATABASE_URL` | Explicit owner connection for one-time import |
| `DATABASE_POOL_MAX` | Pool size, default 2; accepted range 1–20 |
| `DATABASE_CA_FILE` | Optional trusted database CA PEM path |
| `SESSION_SECRET` | Stable signing secret shared across app instances |

The driver verifies remote TLS certificates and permits plain PostgreSQL only
on loopback. URL SSL options cannot disable remote certificate verification.
Queries use bound values, qualified private tables, and unnamed statements.
Transactions pin one client until commit/rollback; no session search path is
required. Start after setting the environment, or use a Git-ignored env file:

```sh
node --env-file=.env src/server.ts
```

Keep test stub flags out of deployment configuration. Bootstrap credentials
create an Admin only when none exists; imported accounts are not reset.

## Rehearse a source snapshot

Use an already approved private snapshot and its source manifest:

```sh
pnpm db:rehearse --source <snapshot.db> --manifest <source-manifest.json> --report <new-private-report.json>
```

This creates temporary local PostgreSQL, imports the snapshot, compares every
field, and checks application query parity under a non-owner runtime role.
The database is removed afterward. Reports contain aggregate counts/checksums,
not account records. Keep reports in the approved private backup directory;
existing reports are never overwritten.

Optionally set `BACKUP_VERIFY_USERNAME` and `BACKUP_VERIFY_PASSWORD` privately
to check a known imported account through the real authentication helper.
The recorded rehearsal verified the Admin credential. Cleaner password sign-in
still needs the owner's private credentials for preview acceptance.

## Import into the selected target

Apply migrations first. Set `IMPORT_DATABASE_URL` privately to the owner
connection of the intended empty database, then run:

```sh
pnpm db:import --source <snapshot.db> --manifest <source-manifest.json>
```

The importer validates SHA-256, size, integrity, relationships, and source
issues. It locks all six target tables, refuses existing rows, inserts parents
before children in bound batches, and compares every column before committing.
IDs, hashes, ranks, periods, timestamps, claims, slots, and Slack mappings are
preserved. Identity sequences retain SQLite's historical AUTOINCREMENT marks,
including deleted IDs, and restart transactionally.

The source is never opened for writes. Resolve malformed timestamps, periods,
out-of-range IDs, or normalization collisions in a separately reviewed copy;
do not silently drop or change source records to force an import through.

Final cutover still needs a fresh authoritative snapshot and write pause.
The [durable-state implementation](serverless-state.md) is verified locally.
Hosted background execution and recovery scheduling must pass preview acceptance before the production switch in
[migration.md](../plans/migration.md).
