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
was available on `PATH`/in the process environment during the initial baseline.
The subsequent acquisition found the existing token in private
`mise.local.toml` and installed verified Fly CLI `v0.5.14` under ignored
`data/tooling/flyctl/`. See [the completed production acquisition](../backups/fly-v1-2026-11-22.md).

On the verified source machine, run an online backup with SQLite's backup API
or its `.backup` command and transfer that snapshot through an authenticated
private channel. `scripts/fly-snapshot.cjs` provides the same self-contained
backup operation for the existing v1 image. With Fly credentials configured
privately, PowerShell can pass it over SSH stdin without nested JavaScript
quoting:

```powershell
Get-Content -Raw scripts/fly-snapshot.cjs |
  & ./data/tooling/flyctl/flyctl.exe ssh console --app <verified-app> --machine <verified-machine> `
    --command 'node - --source /data/app.db --output /data/staycrew-backups/<unique-name>.db --app-root /app'
```

The source is opened read-only; destination files use exclusive creation.
The script emits a source manifest with checksum, size, six table counts,
integrity checks, and source app/machine/path. Keep the source snapshot on the
persistent volume: `/tmp` did not survive the observed Fly auto-stop. Transfer
the snapshot and its `.manifest.json` through `fly ssh sftp get` into an
explicitly approved private destination. Do not put credentials on CLI flags
or print them while loading the private configuration.

If the backup cannot run online, schedule a write pause and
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

Verify the source manifest's SHA-256, size, counts, integrity, relationships,
and absence of an unverified WAL sidecar:

```sh
pnpm db:verify --source <private-snapshot.db> --manifest <source-manifest.json>
pnpm db:restore-check --source <private-snapshot.db> --manifest <source-manifest.json> --output <new-private-restore-copy.db>
```

The restore check opens only the independent copy with startup migrations and
compares all six tables before/after, including IDs, hashes, timestamps, and
Slack mappings. It exercises the real Fastify plugins via `inject()` without
opening a network port. It checks leaderboard/property/review/usage responses,
each cleaner's status, and 401/403 Admin boundaries. The original snapshot is
verified again afterward.

Optionally configure `BACKUP_VERIFY_USERNAME` and `BACKUP_VERIFY_PASSWORD`
privately to check a known account using the app's hash-comparison helper.
No plaintext credential is written in the resulting report. Role checks use
ephemeral locally signed test sessions; they do not establish that every
account's password was tested through HTTP sign-in.

For manual verification, open a copy of the backup with SQLite
without relying on the original source or WAL files. Check all six counts,
relationships, representative rankings/picks, and sign-in using a known
private account. The source snapshot must remain unchanged. Keep restore copies
and reports in the approved private backup directory.

Keep the rehearsal separate from final cutover. The final snapshot must
account for every write after the rehearsal; use the write pause and rollback
sequence in [migration.md](../plans/migration.md).
