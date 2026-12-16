# Production setup and cutover

Use this guide to release and recover the independently hosted app. The later
sections preserve the original migration procedure and evidence from
23 November 2026.

## Routine Production releases

Vercel builds protected previews for open pull requests and automatically
releases verified merges to `main` at
[staycrew-v2.vercel.app](https://staycrew-v2.vercel.app).

1. Create a feature branch and open a pull request targeting `main` when the
   change is ready for review. Vercel's Ignored Build Step skips Preview builds
   for branches without an open pull request. [Vercel's PR-only build settings](https://vercel.com/changelog/pull-request-only-preset-now-available-for-preview-builds)
2. Open the protected Preview URL from the PR and test the changed behavior.
   If Vercel reuses a canceled build for the same commit when the PR opens,
   push the next commit to the open PR to trigger its Preview.
   Preview has a shared, isolated Supabase fixture database. Use test accounts
   and test records there. The normal Preview uses the assistant test stub.
   For schema changes, verify an export and restore rehearsal and coordinate
   compatible migrations before merging. [Preview guide](vercel-preview.md)
3. Bring the PR up to date with `main`. GitHub branch protection requires a PR
   with the `check` and `secrets` jobs green, including for administrators.
   Record the deployment ID currently serving the public URL before merging.
   [Application checks](../../.github/workflows/preview-checks.yml) ·
   [Secret scanning](../../.github/workflows/checks.yml)
4. Merge the PR. Vercel creates the Production deployment from the resulting
   `main` commit. Confirm the deployment is `READY` and serves the public URL.
   Smoke-test the sign-in page and anonymous API rejection, then check the
   affected feature with the appropriate account. Save the SHA, deployment ID,
   check results, and prior deployment ID in the release record. [Stage 3 smoke-test example](../migrations/stage3-production-2026-12-01.md#post-release-checks)

If a release fails after promotion, confirm the prior deployment is compatible
with the current schema and credentials. Run
`vercel rollback <previous-deployment-id>` and repeat the public URL checks. Vercel Hobby can
roll back to the immediately previous Production deployment. Preserve the
database and its writes. If the prior app is incompatible with the current
schema, follow the release-specific recovery plan. [Vercel rollback](https://vercel.com/docs/cli/rollback)

## Backups and service retirement

Keep a private logical export of the `staycrew` schema and verify a restore in
an isolated database. Record the schema revision and checksum. Document the
Slack recovery schedule and its configuration separately, since the export
covers application data and excludes Cron and Vault. [Original export and restore evidence](../migrations/production-cutover-2026-11-23.md) ·
[Supabase backups](https://supabase.com/docs/guides/platform/backups)

For a planned shutdown, stop incoming Slack events and user writes, allow
queued work to finish, and disable the Supabase recovery schedule. Take and
verify a final export before retiring the Vercel deployment, database, and
provider credentials. Keep backups according to the owner's retention policy.

## Original migration handoff

The [23 November cutover record](../migrations/production-cutover-2026-11-23.md)
contains the original deployment, final backup, import, restore, and integration
evidence.

- The tested Production artifact is `dpl_CGuScPs6eKi5tLHfFrPSQ7Ywy4Gm`, revision
  `7ed361387514913b11049d2bf54977851da6f50f`, Sydney. Its public alias mapping
  is verified and the owner confirmed the page and private Admin login.
- The final write-paused SQLite snapshot preserved all 189 source rows. The
  reviewed 13 Preview rows were backed up, then replaced atomically together
  with the private Admin password hash. Cleaner hashes and other fields remain.
- Post-import PostgreSQL export/restore preserved every field and all eight
  policies. Imported-data handler checks matched rankings, ownership, reviews,
  usage and all five Cleaner profiles; access boundaries passed.
- The old Preview role has NOLOGIN, no backend membership/application access,
  and zero sessions. The restricted Production role remains separate.
- Slack's new webhook was verified and saved. A real owner-initiated message,
  live AI usage, and a completed threaded reply passed in one worker attempt;
  private payload, response and lease were cleared.
- Recovery job 1 is active each minute. Three scheduled HTTP probes returned
  200 with an empty drain; the temporary probe was removed. Main-job runs
  succeeded and the active definition matches the reviewed command hash.
- All temporary share links were revoked. No error/fatal runtime log group
  or Supabase security finding was returned in the final scoped checks.
- The full automated public HTTP script was not executed because usage limits
  prevented approval review. Owner browser access and real scheduler/Slack
  delivery provide the public verification evidence instead.
- Fly remains stopped and cordoned with its volume retained. Main auto-deploy
  is disabled. Future hosted Preview work requires an isolated database.

The sections below document the owner-guided migration from Fly and SQLite.
The owner handled account and dashboard setup personally during that migration.

## 1. Verify source Fly access

The source belongs to `comp4020-agentic-coding-studio`. The approved credential
already in ignored `mise.local.toml` successfully accesses the recorded app.
Load it privately into the Fly process environment; never print it or pass it
through a CLI token flag. A personal account's app listing may not include the
course app. Prefer the recorded source credential before requesting another login.

If a replacement interactive login is actually required, use the repository's
PowerShell terminal:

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
The configured owner connection is saved only in ignored
`data/supabase-setup/import.env` as `IMPORT_DATABASE_URL`. A hidden local prompt
URL-encodes the password. The project CA is configured through
`DATABASE_CA_FILE`; hostname and certificate verification remain enabled.

The direct IPv6 endpoint is unreachable locally. The owner supplied the
Session pooler endpoint `aws-1-ap-southeast-2.pooler.supabase.com:5432`, username
`postgres.mjjpzokvfntkzamlcenk`, database `postgres`. TLS, owner privileges,
session persistence, `pg_dump`, and independent restore now pass through it.
This is an explicitly verified IPv4 fallback; do not use transaction pooling
for import/export or purchase an IPv4 add-on automatically.
If the password is unavailable, the owner performs any reset and records the
new value privately. The application runtime uses a different database role.

These gates are recorded in [the backup and owner verification](../backups/fly-v1-2026-11-23.md).
Keep owner credentials out of the application's runtime configuration.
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

The current Vercel UI uses **Secret** and **Config** types; Secret replaced the
older Sensitive toggle. The 11 Production variables may all be stored as Secret
for a single batch import. Select only Production for that batch and preserve
the existing Preview entries. Do not include the owner/import environment file.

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
| `CHANNEX_API_KEY`, `CHANNEX_BASE_URL`, `CHANNEX_APP_URL` | Channel Manager only. Key is owner-held; without it the Channel Manager answers 503 `channex_unconfigured` for Channex calls |
| `CHANNEX_WEBHOOK_SECRET` | Channel Manager only. Shared secret sent as `x-channex-webhook-secret`; unset refuses every webhook |
| `NODE_OPTIONS` | `--experimental-require-module` for the current dependency graph |
| `ASSISTANT_TEST_STUB`, `SLACK_TEST_STUB` | Absent in Production |
| `SEED_ADMIN_*` | Do not rely on these to reset an imported account |

Provision the separate non-owner Production database login with the same backend
group and startup privilege checks. The private prepared SQL file is
`data/production-setup/create-runtime.sql`; the matching private environment is
`data/production-setup/production.env`. The owner runs the SQL in this exact
project's SQL Editor. It creates `staycrew_production` and grants only the existing
backend group; it does not alter Preview credentials or application data. The
password stays in the ignored environment file; SQL contains its SCRAM verifier.
The actual hosted login and startup privilege predicate were verified after
execution; aggregate evidence is `data/production-setup/runtime-verification.json`.

The environment file has 11 keys, distinct Production session/recovery secrets,
and no owner connection, seed credentials, or test stub flags. The owner imported
it to Vercel targeting only Production, storing every value as Secret. The
application uses the restricted Production login. Before importing into the currently shared
Preview database, remove the Preview role's backend membership and login access
and terminate its remaining sessions. Merely deleting Preview environment
variables does not invalidate credentials embedded in old deployments. Verify
old Preview requests can no longer write before clearing synthetic data.

Replace the imported public demo Admin credential privately before exposing the
new application. Seeding an existing database will not change that hash. Verify
the private credential against the imported account and invalidate old sessions
with the separate Production session secret. Preserve Cleaner passwords/hashes.
The private `configure-admin.ps1` prompt prepares a new Admin password and a
verified bcrypt hash without touching a database. It rejects mismatched input,
passwords shorter than 12 characters, and values beyond bcrypt's 72-byte limit.
Apply the prepared hash within the final import transaction, then verify login
without displaying or committing the credential.

## 5. Configure recovery and access

The protected `/api/internal/slack/drain` requires the Production `CRON_SECRET`.
Choose a recurring caller that meets conversational retry timing and included
plan limits. Vercel's legacy Hobby Cron runs only daily; its newer Hobby
Schedules allow every 15 minutes with 15-minute jitter. Neither should silently
be treated as a one-minute retry schedule.

The active recurring caller uses Supabase Cron with `pg_net`, with
the signing secret in Vault. The owner enables the extensions through the
prepared SQL, then creates `staycrew_production_cron_secret` in Vault using the
existing Production `CRON_SECRET`. Do not generate a different value or expose
the Vault view to runtime roles.

`pg_net` queues request headers in tables that database login roles can read.
Do not send the bearer secret through it, even when the value comes from Vault.
Sign `staycrew:slack-drain:v1:<unix-seconds>` with HMAC-SHA256 and send only
`x-staycrew-timestamp` and `x-staycrew-signature: v1=<hex>`. The receiver rejects
wrong keys/scopes, malformed headers, and timestamps over 60 seconds away.
Direct manual/Vercel bearer callers remain supported; the Supabase job uses
only signatures. Captured signatures expire, and the shared secret stays in
Vault. See [queued header visibility](https://supabase.com/kb/troubleshooting/database-roles-can-read-request-headers-queued-by-pg_net-ad6357)
and [Supabase's signed-job guidance](https://supabase.com/kb/troubleshooting/how-to-stop-pg_cron-jobs-from-running-on-a-restored-project-or-branch).

The prepared job starts inactive, runs each minute after deliberate activation,
and calls the verified `staycrew-v2.vercel.app` Production domain only when a
nonexpired job is due. A 280-second HTTP timeout accommodates the existing
bounded two-job worker. Verify the actual installed signatures, Vault access,
job definition and inactive state before activation. First prove recurring
HTTP delivery against the released artifact with an empty queue; then enable
the conditional job and verify retained response/run metadata. Manual recovery
of a real checkpoint was already proven in provider acceptance.
The reusable owner-run SQL is kept in `scripts/enable-slack-recovery.sql` and
`scripts/prepare-slack-recovery.sql`. Delivery verification and activation use
`scripts/probe-slack-recovery.sql` and `scripts/activate-slack-recovery.sql`.
The preparation script refuses an existing job or a
missing Vault secret and creates the new job inactive within one transaction.
Review its configured Production URL before reuse. These operational scripts
are excluded from the deployed application package.

Keep `net` outside the Data API's exposed schemas. Supabase manages its grants;
do not assume an owner-issued `REVOKE` can restrict those platform-owned tables.
Application exports include only `staycrew`, excluding cron jobs and Vault.
Before branching with data or restoring a physical copy, review copied jobs and
rotate the Production signing secret on both the original Vault and receiver.
Do not put the secret in a URL or a committed SQL file.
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

## 7. Stage, verify, and release the initial migration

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
