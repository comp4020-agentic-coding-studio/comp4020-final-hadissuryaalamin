# Stocktake: operations and release

**Status:** implementation complete, release not started
**Date:** 13 December 2026
**Branch:** `feat/stocktake`

This file is the operational handover for Stocktake. It records what ships, how
to configure it, the exact release checklist, and what cannot be undone. It
contains no private records, credentials, supplier prices or deployment
identifiers. The release steps in [plan.md](plan.md) §12 are the owner's; this
file prepares them and does not perform them.

## 1. What ships

| Item | Path | Notes |
| --- | --- | --- |
| Retire the old tables | `supabase/migrations/20261212090000_stocktake_retire_legacy.sql` | Drops nine legacy tables. Permanent. |
| Stocktake schema | `supabase/migrations/20261212090100_stocktake_v2.sql` | Adds the two roles, ten tables, two sequences and one helper function. |
| Feature code | `src/features/stocktake/` | Operations, routes, storage, purge and read models. |
| Browser code | `public/stocktake/` and the Stocktake HTML pages | S1–S16. |
| Private importer | `scripts/import-stocktake.ts` | Owner-run, explicit file paths. |
| Purge schedule | `scripts/enable-stocktake-purge.sql`, `scripts/disable-stocktake-purge.sql` | Written, not executed. |
| Access decision | [0012](../../decisions/0012-stocktake-access.md) | Supersedes only the obsolete parts of 0002. |

## 2. PostgreSQL only

Stocktake has no SQLite fallback. Every Stocktake route checks the database
after authentication and the role check, and returns
`503 stocktake_unavailable` when the connection is not PostgreSQL. The rest of
StayCrew keeps its existing SQLite comparison path.

The schema lives in the private `staycrew` schema. The runtime login is a
non-owner member of `staycrew_backend`; it has table DML and sequence use, not
schema ownership. Application Admin, Cleaner, Storekeeper and Purchasing
accounts are separate from the PostgreSQL login.

## 3. Private Catalogue import

The importer is a private owner release script. It is not exposed through the
app and does not accept a hosted URL from a browser.

```sh
node scripts/import-stocktake.ts --items <items.csv> --suppliers <suppliers.csv> [--dry-run]
```

- `IMPORT_DATABASE_URL` supplies the owner connection. It is deliberately
  separate from the runtime `DATABASE_URL`.
- `--dry-run` validates every row and reports totals without writing.
- All rows are validated before one transaction takes the Stocktake advisory
  lock. Only missing suppliers, categories and items are inserted. Existing
  rows are never updated, so Admin edits survive a repeat run.
- The importer writes no `stocktake_events` or audit lines because it has no
  signed-in actor. Its JSON summary is the report.
- Reports contain aggregate counts, row locations and field names only, never
  private values.

The owner supplied the exact source headers on 13 December 2026; they are
recorded in [contracts.md](contracts.md) under "Gaps found while building".
The private dry run and the real import are release actions. Their totals are
release evidence and are not committed.

## 4. Private image storage

Photos are stored in a private Supabase Storage bucket. The browser never
receives a storage key or credential; the server streams bytes through
`src/features/stocktake/storage.ts`.

| Setting | Purpose |
| --- | --- |
| `SUPABASE_URL` | Project URL for the Storage API |
| `SUPABASE_STORAGE_KEY` | Server-side Storage credential |
| `STOCKTAKE_BUCKET` | Private bucket name |

All three must be present. A partial configuration is treated as no
configuration, and the photo routes return `503 image_storage_unavailable`.
Objects use random `stocktake/<uuid>.jpg` keys. Uploads are JPEG only and at
most 4 MB. Count and evidence photos are served `private, no-store`; item
photos are served `private, no-cache` with a SHA-256 ETag.

## 5. Hourly image cleanup

`scripts/enable-stocktake-purge.sql` creates one hourly `pg_cron` job named
`staycrew-stocktake-purge`. It calls
`POST /api/internal/stocktake/purge` with an HMAC signature using the
`staycrew:stocktake-purge:v1` scope and the existing
`staycrew_production_cron_secret` Vault secret. The route refuses the bearer
fallback and returns 503 when `CRON_SECRET` is not configured.

Preconditions: `pg_cron`, `pg_net`, `pgcrypto` and Vault are enabled, and the
named Vault secret exists. The enable file fails loudly if the job already
exists or a precondition is missing. `scripts/disable-stocktake-purge.sql`
removes the job.

The checked-in file targets Production. It posts to
`https://staycrew-v2.vercel.app/api/internal/stocktake/purge` and reads the
`staycrew_production_cron_secret` Vault secret. Do not run it verbatim against
Preview. For the Preview rehearsal (§6 step 7), substitute:

| Production value | Preview value |
| --- | --- |
| `https://staycrew-v2.vercel.app` | the Preview deployment URL |
| `staycrew_production_cron_secret` | a Preview-only Vault secret name |
| no cookie header | a `cookie` header with the Preview deployment-protection `_vercel_jwt` |

The Preview deployment must set `CRON_SECRET` to the same value as the Preview
Vault secret, or the route returns 503. The Preview job must be removed after
the rehearsal so it cannot keep posting to Preview.

Each run selects at most 100 rows, marks them deleted under the shared
Stocktake lock, deletes the objects outside the lock, then marks successful
rows purged under the lock. Eligible rows are count photos older than 90 days,
unattached uploads older than 24 hours, and explicit removals. Attached order
evidence and current item photos are kept. A failed delete stays retryable; an
already missing object counts as deleted. Each run writes one system audit
summary with counts only.

**Do not run either SQL file from implementation or test work.** Enabling the
schedule is a separately approved release action, and it is proven in Preview
before Production.

## 6. Release checklist

These are the owner's steps from [plan.md](plan.md) §12. They are listed here
so the release package is reviewable; none was performed by the implementation.

### Preview

1. Obtain separate approval for Preview changes.
2. Apply the two migrations to the isolated Preview target, in order.
3. Configure private storage and the server settings in §4 and §5.
4. Deploy the reviewed application revision.
5. Import synthetic data and create synthetic accounts.
6. Run the complete web flow and the access checks.
7. Enable the hourly purge schedule in Preview with the Preview substitutions
   in §5 (Preview URL, Preview Vault secret, deployment-protection cookie), not
   the Production values in the checked-in file.
8. Prove scheduled deletion, retry after storage failure, expired-photo
   denial, retained count history and retained evidence.
9. Record the result before requesting Production approval.

Do not first test the scheduler in Production.

### Production

1. Resolve Q1 and Q2 (PRD §16) and confirm storage allowance and operational
   ownership.
2. List the current row counts of the nine old tables. If they have grown since
   12 December 2026, stop and ask.
3. Make a normal private export of the rest of the schema. Keep it out of the
   repository.
4. Obtain one approval covering the migration and activation steps.
5. Apply only the reviewed migrations, in order, with no `CASCADE`.
6. Verify the schema, grants, event permissions and existing application
   behavior.
7. Configure the private bucket and server settings.
8. Deploy the approved application revision.
9. Run the private Catalogue import as a dry run, then for real.
10. Verify the approved aggregate totals, frequencies, corrected linen
    assignments and starting settings.
11. Create the owner-approved Storekeeper and Purchasing accounts.
12. Enable the already-proven hourly purge schedule.
13. Check role destinations, a complete operational flow and the existing
    Admin/Cleaner functions.
14. Record the release outcome without private data.

## 7. Old tables and rollback limits

The retire migration drops these nine tables, child tables first, with no
`CASCADE`:

| Legacy table | Rows on 12 December 2026 |
| --- | ---: |
| `stock_items` | 232 |
| `stocktake_sessions` | 2 |
| `stock_counts` | 2 |
| `purchase_orders` | 1 |
| `purchase_order_lines` | 9 |
| `deliveries` | 0 |
| `delivery_lines` | 0 |
| `soiled_linen_reports` | 0 |
| `tool_access` | 0 |

The owner confirmed on 12 December 2026 that these tables hold only test data
and may be dropped without a backup. **The drop is permanent.** Rolling back
the application does not restore them. The application can be rolled back on
its own, because the current version works with the new schema, but the deleted
legacy records cannot be recovered. Keep the private export for as long as the
owner decides.

## 8. Four-week checks

After four weeks of use, review with the owner:

- **Duplicate ordering.** Count incidents where a shortage was ordered twice
  because an approved order was overlooked. The target is none.
- **Count duration.** Record the time taken per count to judge whether the
  count frequencies are practical.

Do not change frequencies, PAR values or cover percentages automatically.

## 9. Verification evidence

Recorded on 13 December 2026 from the repository root. Full output is in
[verification.md](verification.md).

| Label | Command | Result |
| --- | --- | --- |
| V1 | `pnpm typecheck` | exit 0, no diagnostics |
| V2 | `pnpm test:unit` | exit 0, 87 files, 837 tests |
| V3 | `pnpm check:postgres` | exit 0, 17 database files/267 tests and 7 running-server files/49 tests |
| V4 | `pnpm eval --mode replay` | exit 0, 28/28 messages across 22 scenarios |
| V5 | `pnpm eval:stage3` | exit 0, exact replies 36/36, paid API calls 0 |
| V6 | `pnpm test:stocktake-ui` | exit 0, 16 passed, 16 desktop tests skipped by the config |
| V7 | `git diff --check` | exit 0, no output |

Visual comparison with the mockups is skipped by the owner. The browser tests
save screenshots for the owner to look at; none is committed.

## 10. Unresolved issues and open questions

- **Q1 (PRD §16).** Are the count units right for items sold in packs? Needs an
  owner answer before launch.
- **Q2 (PRD §16).** Is 10% enough linen to last from Friday's delivery to
  Monday's? Needs an owner answer before launch (ST-17).
- **ST-40.** A Slack reply cached from an earlier attempt is not bound to the
  original recipient after a relink. This is an existing issue; role
  rechecking does not solve recipient identity binding.
- **ST-34.** A manual role edit affects an existing WebSocket when it
  reconnects. New upgrades check the current identity; Stocktake uses polling.
- **Private import totals.** The owner's dry run and real import totals remain
  release evidence and are not committed.
- **Preview scheduler proof.** Scheduled deletion and retry after storage
  failure are proven in Preview, not in this repository.
