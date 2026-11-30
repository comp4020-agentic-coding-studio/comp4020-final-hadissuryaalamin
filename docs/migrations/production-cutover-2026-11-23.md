# Production cutover — 23 November 2026

StayCrewV2 is operational at [staycrew-v2.vercel.app](https://staycrew-v2.vercel.app).
The owner confirmed the page and private Admin login in their browser. The Slack
webhook was verified and saved, a real message completed with a threaded bot
reply, and recurring recovery is active.

## Released artifact

| Field | Evidence |
|---|---|
| Deployment | `dpl_CGuScPs6eKi5tLHfFrPSQ7Ywy4Gm`, Production, READY, Sydney `syd1` |
| Application revision | `7ed361387514913b11049d2bf54977851da6f50f` |
| Production alias | `staycrew-v2.vercel.app`; promotion mapping completed at `2026-11-23T05:19:10.898Z` |
| Build inputs | 56 allowlisted files; no private files or known secret matches |
| CI | [Recovery authentication](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/45113313182) and [release setup](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/45113772239) passed |
| Checks | Typecheck, 305 unit tests, 35 PostgreSQL tests including 28 replay messages, 19 HTTP contracts |
| Staged acceptance | 20 HTTP checks, including current/expired/invalid recovery signatures and bearer compatibility |

The direct alias API and promotion-mapping API confirmed the deployment mapping.
The deployment summary's alias array remained empty, so that summary was not used
as the mapping evidence. The tested Production artifact was promoted without a
rebuild. Main auto-deploy remains disabled.

## Final backup and import

The owner authorized the write pause and replacement of the reviewed synthetic
Preview data. The single Fly source machine was cordoned before backup, started
only while cordoned, and stopped afterward. Control-plane checks confirmed service
exclusion throughout. The supplemental public HTTP probe did not return an
expected blocked response; the cordon and stopped state are the pause evidence.

The final SQLite online backup includes committed WAL and passed checksum,
integrity, foreign keys, counts, and independent restore. Its checksum matches
the earlier rehearsed snapshot, demonstrating unchanged source data through the
new capture rather than assuming the old capture was final.

| Artifact | Private location and SHA-256 |
|---|---|
| Final SQLite, 57,344 bytes | `data/backups/fly-final-20261123T051442Z/source.db`; `b7e7c654a51f17d7b57641865ca64bb76b4fa8f8ee51f8e2c102bdd6a6ef9e67` |
| Pre-cleanup target export | `data/backups/supabase-preview-181b7c4f-2620-48ea-9da8-8ce4fd2dbfbf/application.dump`; `bef51306e7a041179816db77f41155bd7fcb39ab0d7c07f82b63e39c0880b440` |
| Post-import export, 30,272 bytes | `data/backups/supabase-production-ae06daa4-95bb-4981-a16e-0d250c9ee30a/application.dump`; `7d75a87ea516af5d57c4c2b633840c24c3c254f2bdc8f938fa1161cacc9ded59` |

Both PostgreSQL archives were independently restored into disposable, loopback-only
PostgreSQL 17.12, comparing every field and all eight RLS flags/policies. The
pre-cleanup export matched the reviewed 13-row Preview fingerprint.

Before cleanup, `staycrew_runtime` lost backend membership and login access; it
had no application schema/DML access and zero sessions. Production continues
through the separate restricted `staycrew_production` role with verified TLS.

Cleanup, import, sequence reset and the private Admin password change committed
together at `2026-11-23T05:16:46.246Z`. An injected-failure rehearsal proved that
all Preview rows and identity state roll back together. The importer verified
every source field before the intentional Admin hash replacement; every other
user field and Cleaner hash was rechecked afterward.

| Table | Imported rows |
|---|---:|
| users | 6 |
| cleaners | 5 |
| reviews | 23 |
| properties | 41 |
| picks | 15 |
| assistant_usage | 99 |
| **Core total** | **189** |

Pending proposals and Slack jobs were empty at import. The actual handler
authenticated the new Admin password and matched the source leaderboard,
property ownership, review summary, usage, and all five Cleaner profiles.
Cleaner access to Admin data and unauthenticated access were rejected.

## Live integrations and verification limits

The owner saved Slack's Event Subscription URL as
`https://staycrew-v2.vercel.app/api/slack/events` after Slack displayed Verified.
A subsequent owner-initiated message created one job at
`2026-11-23T05:37:20.384Z`. It completed in one attempt, the owner saw the threaded
reply, and payload, response and lease token were cleared. Live AI usage recorded
3,118 input tokens and 140 output tokens. Historical usage therefore advanced
normally from 99 to 100 rows; this is a new post-cutover request.

Supabase recovery job 1, `staycrew-slack-recovery`, is active each minute and calls
the public endpoint only when work is due. Three temporary scheduled probes
returned HTTP 200 with `processed: 0`, no timeout and no error. The temporary
probe was removed. Main-job runs at 05:37 and 05:38 UTC succeeded and the active
command matches the reviewed SHA-256
`b5f1f1c54e9effa14928bdc6d4955026c22b847e860624bfcfcbd96ac009bf0f`.

Scheduler requests contain a scoped HMAC signature valid for 60 seconds. The
shared secret stays in Vault; runtime Vault access is denied and the Data API
rejects the `net` schema. See the [recovery runbook](../guides/production-cutover.md#5-configure-recovery-and-access).

The automated public multi-identity HTTP script was not executed: account usage
limits prevented automatic approval review. The platform described this as a
review failure, not an unsafe-action determination. No bypass was attempted.
Production access is instead evidenced by the owner's browser login, real
scheduled HTTP responses, and the real Slack event, AI call, and reply, alongside
the imported-data handler checks before promotion.

The scoped 15-minute Vercel error/fatal log query returned no groups, and Supabase
security advisors returned no findings after integration verification.

The staged provider checks used an estimated US$0.04835. The final owner-initiated
Slack request adds US$0.007636, for a token-based estimate of US$0.055986, using
[Anthropic's published rates](https://platform.claude.com/docs/en/about-claude/pricing).
This estimate is separate from hosting and database quotas.

## Operations after release

- Keep Fly machine `8747e70c01e948` stopped and cordoned, retaining encrypted volume
  `vol_r6861jmxxene5dp4` until the owner separately decides to retire it.
- Do not return traffic to old SQLite after Production accepts writes without
  stopping new writes and reconciling PostgreSQL changes.
- Keep the old Preview role blocked. Provision an isolated Preview database
  before resuming hosted development; do not re-grant access to Production.
- Keep backups, credentials, account hashes, message content and private evidence
  under ignored `data/`, outside Git. Routine backup/export remains an owner
  operation; recovery scheduling does not create backups.
- Application exports include only `staycrew`, excluding cron jobs and Vault.
  Review copied jobs and signing-secret rotation before physical restores or
  branches with data.
- Keep main auto-deploy disabled until release automation is deliberately
  configured and verified.

Private aggregate evidence is in `data/production-setup/final-release-verification.json`
and the referenced backup, import, application and recovery reports. Documentation
updates after release do not change the deployed application inputs.
