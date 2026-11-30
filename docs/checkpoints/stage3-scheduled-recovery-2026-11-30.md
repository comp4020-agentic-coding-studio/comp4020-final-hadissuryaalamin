# Stage 3 checkpoint: automatic Preview recovery

Date: 30 November 2026 (Australia/Sydney).

After the owner explicitly approved the temporary Vault transfer, the bounded
Supabase Cron probe recovered the failed synthetic Slack reply automatically.
The test driver made no recovery request after confirmation failed. The worker
completed attempt 2 using its saved reply, with one claim and two assistant
usage rows unchanged. Langfuse API read-back verifies three traces and
16 observations, including zero model generations on recovery.

## Scope and sequence

The test used the existing protected Preview deployment
`dpl_CBCDJbhgwo2qY4Gd4gs5T77joEDC` and isolated database
`pkfgxqnjozfjkfzsflpo`. The previously installed Cron/HTTP extensions and
reviewed [probe SQL](../../scripts/stage3-preview/scheduler-probe.sql) were
reused. Application source, dependencies, migrations, environment variables
and deployment were unchanged. The preceding implementation is committed as
`e25f890`; no push or Production change occurred.

The approved Vault entry held only a ten-minute deployment-protection JWT,
five expiring recovery signatures, one synthetic event ID and a four-minute
deadline. No long-lived application secret was transferred. The earlier
[review](stage3-scheduler-probe-review-2026-11-30.md) records the destination,
pg_net header visibility and initial approval rejection.

| Sydney time | Verified event |
| --- | --- |
| 21:00:58 | Test starts with an empty queue and original fixture picks |
| 21:01:03 | Unit 4 claim committed; simulated delivery fails; reply checkpointed |
| 21:01:33.587 | Natural 30-second backoff ends |
| 21:02:00.099 | Supabase Cron starts the probe; scheduled run succeeds |
| 21:02:00.134 | pg_net records HTTP 200 with `processed: 1`, no error or timeout |
| 21:02:01.379 | Read-only driver observes completed attempt 2 and erased saved payload/reply |
| 21:03:00 | Next Cron tick sees the completed job and unschedules the probe |
| 21:03:21 | Fixture restored, temporary Vault entry removed, access link revoked |

Cleanup completed before the probe's 21:05:03 deadline. The separate ten-minute
JWT expiry was 21:10:42. Local private credential payloads were redacted after
cleanup. The deployment-only share-link revocation returned zero remaining
links. A final request without credentials again requires Vercel Authentication.

## Trace and state checks

| Trace | Observations | Model generations | Result |
| --- | --- | --- | --- |
| Proposal job | 7 | 2 | `proposal_created`, simulated `delivered` |
| Confirmation job | 7 | 2 | `claim_created`, then `delivery_failed` |
| Scheduled retry | 2 | 0 | `attempt=2`, `reusedReply=true`, simulated `delivered` |

Each trace has one root, complete parent links and ended observations. The
confirmation's job and delivery correctly have ERROR level; its claim tool
still reports success. Retry contains no assistant, tool or model observation.
The one HTTP response and two successful Cron records distinguish recovery
from the subsequent automatic stop. No paid model call or real Slack send
occurred; this uses the synthetic Preview sender.

Independent final queries confirm zero probe jobs, Vault probe entries,
queued HTTP requests, application jobs, proposals or usage rows. Four users,
31 fictional SOP chunks and two original picks remain. One non-secret
`processed: 1` HTTP response and Cron run history remain as audit evidence.
Production still points to `dpl_A7PHZPHKpV7aCpAHYhEDNPppd15Q` (Stage 2).

Ignored receipts are under `data/stage3-preview/scheduler/`: `report.json`,
`scheduler-evidence.json`, `api-review.json`, `service-final-state.json` and
`final-review.json`. The previous rejected setup receipt is preserved
separately. Existing application checks remain 495 unit tests per selector;
this checkpoint exercises the actual SQL/HTTP scheduler path and performs
no new application-code or UI change.

This verifies bounded automatic Preview recovery. The test scheduler is
removed. A permanent recurring caller, forced runtime termination, new Cloud
UI review, real Slack delivery and Stage 3 Production rollout remain separate.
