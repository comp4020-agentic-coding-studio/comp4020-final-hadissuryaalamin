# Production setup and cutover

Updated on 23 November 2026. The owner authorized completing the migration and
asked to perform account/dashboard setup personally with guidance. Pause at
those setup steps and continue independent implementation or verification.

## Current handoff

- Documentation PR #2 merged at `4471206c572c1adfe45c9c6427080848ebde1524` after
  [CI run 45079880505](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/45079880505) passed.
- [Hosted Preview acceptance](migrations/hosted-acceptance-2026-11-23.md) passed
  55 HTTP requests, with original rows preserved and fixtures cleaned.
- The saved 22 November source snapshot still matches its checksum and all
  189 rows. A fresh independent SQLite restore on 23 November preserved every
  field, all five Cleaner profiles, query results, and role boundaries.
- Fly CLI login completed, but the signed-in account lists no apps and cannot
  access the recorded source app. Source ownership/access needs clarification
  before a final snapshot can be taken.
- Vercel has 12 Preview-only settings and no Production environment settings.
- Owner import access, real provider credentials, scheduling, final import,
  and Production release have not been completed. `main` auto-deploy is disabled.

## 1. Log in to the source Fly account

In the repository's PowerShell terminal, run:

```powershell
$env:FLY_CONFIG_DIR = Join-Path (Get-Location) 'data/tooling/fly-config'
& .\data\tooling\flyctl\flyctl.exe auth login
```

Complete the browser flow using the account that owns
`comp4020-final-hadissuryaalamin`. Do not copy tokens into chat or command flags.
The agent then verifies the exact app, machine, volume, and deployed revision
read-only. Login does not pause writes or change traffic.

## 2. Establish private owner/import access

Open [Supabase Connect](https://supabase.com/dashboard/project/mjjpzokvfntkzamlcenk?showConnect=true).
Copy the **Direct** owner connection into an ignored owner environment file as
`IMPORT_DATABASE_URL`, replacing the password privately and URL-encoding reserved
characters. Use the downloaded project CA via `DATABASE_CA_FILE`; retain hostname
and certificate verification.

The direct endpoint previously had IPv6 only and was unreachable locally.
Resolve that network path before importing or using `pg_dump`; do not replace
it with transaction pooling. Do not purchase an IPv4 add-on automatically.
If the password is unavailable, the owner performs any reset and records the
new value privately. The application runtime uses a different database role.

The agent must prove the connected project, owner privileges, encrypted
transport, importer behavior, and backup/export path before data transfer.
See [Supabase's connection guidance](https://supabase.com/docs/guides/database/connecting-to-postgres).

## 3. Configure independently owned providers

Use a personal Anthropic API account or an explicitly selected compatible
provider. A chat subscription does not supply an application API credential.
Store the key privately as `ANTHROPIC_AUTH_TOKEN` (the app passes it as the SDK
API key), select an available `ANTHROPIC_MODEL`, and set `ANTHROPIC_BASE_URL`
only for the selected provider. Agree on an initial API spending limit before
live evaluation; do not assume the source/course proxy is independently owned.

The owner creates or selects their Slack app and workspace, installs the app,
and records `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, and `SLACK_CHANNEL_ID`
privately. Verify actual scopes/events against the existing Slack integration
before changing its setup. Preserve Cleaner mappings only if the workspace is
unchanged. Any real test messages need an explicitly selected test channel and
recipient scope. Keep the existing source webhook until final validation.

## 4. Prepare the Production environment

Use the existing Vercel project. Set **Production** explicitly in Environment
Variables and keep Preview settings separate. Record key names and targets,
never values, in verification reports.

| Setting | Required treatment |
|---|---|
| `DATABASE_URL` | Separate restricted Production login, pooler endpoint, exact target project |
| `DATABASE_POOL_MAX` | `2` initially |
| `DATABASE_CA_FILE` | `config/certs/supabase-root-2021.crt` |
| `SESSION_SECRET` | New stable Production secret; retain it across instances/deployments |
| `CRON_SECRET` | New Production bearer secret, also stored privately in the recovery scheduler |
| `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL` | Independently owned provider credentials and selected model |
| `ANTHROPIC_BASE_URL` | Only when the selected provider requires a custom endpoint |
| `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `SLACK_CHANNEL_ID` | Owned app/workspace configuration |
| `NODE_OPTIONS` | `--experimental-require-module` for the current dependency graph |
| `ASSISTANT_TEST_STUB`, `SLACK_TEST_STUB` | Absent in Production |
| `SEED_ADMIN_*` | Do not rely on these to reset an imported account |

Provision the separate non-owner Production database login with the same backend
group and startup privilege checks. Before importing into the currently shared
Preview database, remove the Preview role's backend membership and login access
and terminate its remaining sessions. Merely deleting Preview environment
variables does not invalidate credentials embedded in old deployments. Verify
old Preview requests can no longer write before clearing synthetic data.

Replace the imported public demo Admin credential privately before exposing the
new application. Seeding an existing database will not change that hash. Verify
the private credential against the imported account and invalidate old sessions
with the separate Production session secret. Preserve Cleaner passwords/hashes.

## 5. Configure recovery and access

The protected `/api/internal/slack/drain` requires the Production `CRON_SECRET`.
Choose a recurring caller that meets conversational retry timing and included
plan limits. Vercel's legacy Hobby Cron runs only daily; its newer Hobby
Schedules allow every 15 minutes with 15-minute jitter. Neither should silently
be treated as a one-minute retry schedule.

A candidate using the existing database is Supabase Cron with `pg_net`, with
the bearer secret in Vault. Verify the installed extensions, HTTP timeout,
permissions, retention of request headers, and actual response before enabling
a schedule. Do not put the bearer value in a URL or a committed SQL file.
Do not assume a successful SQL scheduling statement proves HTTP delivery.

Keep Preview protection enabled. The owner configures the intended Production
access mode so the selected browser users and signed Slack webhook can reach
the application. The application session guards and Slack signature verification
remain mandatory. Verify the scheduler can reach its endpoint through that mode.

Sources: [legacy Cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing),
[Schedules limits](https://vercel.com/docs/schedules/limits),
[Supabase Cron](https://supabase.com/docs/guides/cron),
[pg_net](https://supabase.com/docs/guides/database/extensions/pg_net),
[Vault](https://supabase.com/docs/guides/database/vault).

## 6. Final backup and import

1. Finish owner/provider setup and the live Preview checks first.
2. Agree on a brief write pause covering the source browser and Slack writes.
   Verify source writes have stopped; stopping only a browser tab is insufficient.
3. Take a fresh SQLite online backup on the persistent Fly volume, download it
   into an approved ignored directory, and verify checksum, integrity, foreign
   keys, counts, and independent restore. The 22 November snapshot is rehearsal
   evidence, not automatically the final snapshot.
4. Block Preview writes as described above. Review the exact synthetic rows to
   remove and export the target first. Clear only the confirmed Preview data.
5. Run the existing importer with the verified fresh snapshot and owner connection.
   It must refuse a nonempty destination, preserve every field, reset sequences
   transactionally, and leave the source unchanged.
6. Compare counts, all fields, relationships, ranking/property results, and
   account authentication. Export PostgreSQL and restore into an isolated target.
   Keep the final snapshot, export, and aggregate reports outside Git.

## 7. Stage, verify, and release

Stage a Production build of the CI-verified revision without assigning live
domains. Check its Production configuration, login, role guards, persistence,
claims/releases, model confirmations, Slack processing, and scheduled recovery.
Promote that tested Production build; promoting a Preview rebuilds with different
environment values and is not the same artifact.

Update the Slack webhook and selected live URL only after import validation and
the staged checks pass. Record the release revision, final backup checksum,
deployment ID/URL, cutover time, and post-release HTTP/error checks. Update the
README's current setup and live link, removing current demo credentials while
retaining historical course records.

If rollback is needed, stop new writes and reconcile writes made on PostgreSQL
before returning traffic to Fly/SQLite. Do not overwrite newer data with the
old snapshot. Keep source infrastructure until the owner separately decides to
retire it. Keep `main` auto-deploy disabled until release automation is deliberately
configured and verified.
