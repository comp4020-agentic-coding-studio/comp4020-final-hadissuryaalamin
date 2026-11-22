# Preserve SQLite before migration

`pnpm db:backup` opens the source read-only and uses SQLite's online backup
API. It includes committed WAL records; copying only a live `app.db` file does
not provide that guarantee. No schema migration or admin seeding runs.

For local rehearsal:

```sh
pnpm db:backup --source data/app.db --output data/backups/local-rehearsal.db --source-label local-rehearsal
```

Use a new destination for each snapshot; the command refuses an existing
backup or manifest. On Windows use `pnpm.cmd` if needed. Backups and manifests
contain private operational data: put them outside Git or under ignored `data/`.
The repository also ignores SQLite file extensions and `*.manifest.json`.

The output includes snapshot size, SHA-256, counts for `users`, `cleaners`,
`reviews`, `properties`, `picks`, and `assistant_usage`, integrity and
foreign-key checks, normalized-name collisions, cleaner-role mismatches,
and counts of cleaners over capacity. It does not print rows, passwords,
hashes, Slack IDs, or connection strings.

Broken database integrity or foreign keys abort the snapshot and remove the
incomplete output. Name collisions, role mismatches, or capacity problems
preserve the snapshot for remediation but make the CLI exit unsuccessfully.
Inspect the manifest before importing; never silently discard inconsistent
records to make PostgreSQL constraints pass.

## Authoritative Fly backup

The deployed Fly database is authoritative; the local `data/app.db` is not.
The exact machine, mounted path, account access, and private download location
must be verified before running production commands. No Fly CLI or Fly token
was available in the starting environment.

On the verified source machine, run an online backup with SQLite's backup API
or its `.backup` command and transfer that snapshot through an authenticated
private channel. If the backup cannot run online, schedule a write pause and
checkpoint/close the source cleanly before export. Never download just a live
main file while leaving committed WAL data behind.

After the authoritative snapshot is available privately, validate and preserve
an independent copy:

```sh
pnpm db:backup --source <downloaded-consistent-fly-snapshot.db> --output <private-backup-directory>/fly-v1.db --source-label fly-production-snapshot
```

The source label is an operator assertion, not proof that the file came from
Fly. Record source app/machine, mounted database path, UTC snapshot time,
source commit, and transfer method privately alongside the manifest. A
successful local snapshot cannot satisfy the production-backup acceptance
check.

## Rehearse restore

Verify the manifest's SHA-256, then open a copy of the backup with SQLite
without relying on the original source or WAL files. Check all six counts,
relationships, representative rankings/picks, and sign-in using a known
private account. The automated WAL test reopens a standalone snapshot and
verifies IDs, stored hashes, and Slack mappings; application sign-in still
needs a separate rehearsal with the actual backup.

Keep the rehearsal separate from final cutover. The final snapshot must
account for every write after the rehearsal; use the write pause and rollback
sequence in [migration.md](migration.md).
