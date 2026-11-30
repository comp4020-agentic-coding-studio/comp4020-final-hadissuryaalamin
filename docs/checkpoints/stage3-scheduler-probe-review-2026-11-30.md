# Stage 3 checkpoint: bounded scheduler probe review

Date: 30 November 2026 (Australia/Sydney).

The owner subsequently approved this exact temporary Vault transfer. The
bounded probe passed and its credentials/job were removed; see the
[automatic-recovery checkpoint](stage3-scheduled-recovery-2026-11-30.md).
The review and rejection state below are preserved as history.

The preceding Preview tracing and saved-reply recovery work is committed as
`e25f890` (`Verify Stage 3 Preview tracing and durable reply recovery`). No
push occurred. Automatic scheduled recovery remains unverified: preparing
its temporary Vault payload was rejected by automatic approval review.

## Prepared scope and checks

The target remains the isolated `StayCrewV2 Stage3 Preview` database
(`pkfgxqnjozfjkfzsflpo`) and protected deployment
`dpl_CBCDJbhgwo2qY4Gd4gs5T77joEDC`. Application source, migrations, Vercel
environment values and Production were not changed in this checkpoint.

Operational migration `stage3_preview_recovery_extensions` enabled `pg_cron`
1.6.4 and `pg_net` 0.20.4 on the Preview database. The existing Vault extension
remains 0.3.2. Security and health advisors returned no findings. These are
operational extensions, separate from the four application migrations.

Reviewed operator scripts are ready:

- [enable-recovery.sql](../../scripts/stage3-preview/enable-recovery.sql)
  guards the synthetic database before enabling its scheduling extensions.
- [scheduler-probe.sql](../../scripts/stage3-preview/scheduler-probe.sql)
  prepares a one-minute probe for one checkpointed synthetic job. It stops
  itself when that job finishes or its maximum four-minute window expires.
- [stop-scheduler-probe.sql](../../scripts/stage3-preview/stop-scheduler-probe.sql)
  removes only the named probe and its temporary Vault entry.

The complete scheduler SQL was exercised inside a transaction using an inert
fake JWT/signature fixture. It created the expected cron row, then rolled
everything back. A subsequent catalog check confirmed zero probe jobs, Vault
entries, queued HTTP requests and HTTP responses. This verifies SQL setup and
rollback, without establishing an actual scheduled invocation.

## Credential scope requiring approval

The Vercel deployment-only share token does not work as an automation bypass
header: the request returned the Vercel login redirect. Exchanging that token
through the supported share-link flow yielded a protection cookie that reached
application authorization (401 without a recovery signature). Its JWT expires
with the ten-minute test-access window. This cookie is distinct from a StayCrew
user session; no application login is needed for the signed recovery endpoint.

The proposed temporary Vault JSON contains that short-lived protection cookie,
five minute-specific HMAC signatures, the synthetic event ID and a four-minute
deadline. The application `CRON_SECRET`, session secret, database password,
Slack signing secret and Langfuse keys would not be copied into Vault. After
starting the probe, the test driver would only read database state; Supabase
Cron would invoke the existing signed recovery endpoint.

Supabase grants every database login access to `net.http_request_queue`, where
outgoing request headers briefly appear. The `postgres` role cannot revoke
those platform-owned grants. Initial revocation attempts had no effect; the
operator script now documents that constraint instead of implying private
queue access. The proposal therefore limits headers to expiring recovery
signatures and revocable Preview access, then removes the Vault entry and
revokes that access after testing. See the official
[pg_net privilege explanation](https://supabase.com/kb/troubleshooting/revoking-access-to-pg_net-objects-has-no-effect-0bbc16).

Automatic approval review rejected both attempts to install the live temporary
payload because the owner had not explicitly approved this sensitive transfer
to Supabase Vault. No payload was persisted and no alternative transfer was
used. The scripts and rollback-only SQL check are complete; real activation
requires approval of this exact temporary destination and scope.

## Cleanup and remaining state

The setup had already executed a synthetic proposal and confirmation with a
simulated failed send. After the rejection, its claim, jobs and usage were
removed. The fixture is restored: four users, 31 SOP chunks, two original picks
and zero proposals, jobs or usage rows. The temporary Vercel access link was
revoked, and its private local JWT/payload receipts were redacted.

The extension tooling remains installed, with zero active probe jobs or Vault
probe entries and zero HTTP requests/responses. Ignored receipts live under
`data/stage3-preview/scheduler/`. The earlier 495 unit tests per selector and
hosted manual-recovery result remain valid; no new application test run or
successful automatic recovery is claimed here. These scheduler scripts and
this checkpoint remain uncommitted pending the next step.

The planned probe is temporary acceptance work. A permanent recurring caller,
forced runtime termination, real Slack delivery and Stage 3 Production rollout
remain separate. Vercel's legacy Hobby Cron supports only daily execution;
see its [current limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing).
