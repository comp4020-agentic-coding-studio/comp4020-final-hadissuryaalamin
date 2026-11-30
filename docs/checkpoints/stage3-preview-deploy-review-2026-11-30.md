# Stage 3 checkpoint: Preview deployment review

Date: 30 November 2026 (Australia/Sydney).

This records the review before explicit credential-transfer approval. The
owner subsequently approved the scoped action; deployment and normal-path
trace checks are complete in the [hosted checkpoint](stage3-hosted-tracing-2026-11-30.md).
The blocked state below is preserved as the review history.

## Verified source and target

[GitHub CI run 14](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/46354056301)
passed for `f9560dbb2901f9ec98ab39d7bdfe2697a0dc8812`. Job logs confirm
493 unit tests, 43 PostgreSQL tests and 19 HTTP contracts per selector;
typechecking, category evaluation and artifact upload also succeeded.

A source package was regenerated from that clean commit. All 72 packaged
file hashes match the package previously rehearsed against the isolated
Preview database. No application behavior or dependency changed here.
Known private values were checked against the source package again.

| Setting | Reviewed scope |
| --- | --- |
| Vercel workspace | `hadisssurya-1225`, `team_3COfsZEoibqKxh8yhZILpLas` |
| Vercel project | `staycrew-v2`, `prj_FgoWDlK5zt90xufs9Jwo0FNywm1C` |
| Current workspace plan | Hobby, verified from deployment context |
| Deployment environment | Preview only |
| Configuration branch | `stage3-evaluation-langfuse` |
| Database | Isolated `pkfgxqnjozfjkfzsflpo`, restricted Preview login |
| Answer model | Loopback `scripted-replay`, no paid fallback |
| Slack | Synthetic signing/channel settings and no-op sender |
| Tracing | Opt-in Langfuse Cloud Tokyo, default metadata capture |

Production still serves Stage 2 deployment
`dpl_A7PHZPHKpV7aCpAHYhEDNPppd15Q`. Its environment and domain are outside
this action. The retired Preview role on Production is not enabled.

## Credential-transfer approval required

An attempted branch-only environment-variable creation was rejected by
automatic approval review before configuration was persisted. Its reason was
that continuing Preview work did not explicitly authorize transmission of
this sensitive payload to this exact Vercel project and branch.
An independent metadata read confirmed zero branch-specific variables.
No alternate API or indirect execution was used to bypass the rejection.

The candidate payload is now reduced to the necessary runtime credentials:

- `DATABASE_URL`: the password-bearing restricted connection to the new
  synthetic Preview database, not the Production database.
- `SESSION_SECRET`, `CRON_SECRET`, `SLACK_SIGNING_SECRET`: newly generated
  synthetic application/test secrets.
- `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`: the existing owner-approved
  Tokyo project's keys, for server-side trace export.

Admin bootstrap variables are blank; an Admin password is not needed in the
Vercel environment because the demo accounts are already seeded. Any hosted
login test submits only a synthetic fixture account's password to this
protected Preview. No real Slack bot token or paid model credential is sent.

If explicitly approved, the variables will target only `preview` and the
named branch. Secret values stay outside source files, build artifacts and
documentation. The deployment will use the reviewed files and branch metadata
without merging or changing Production configuration. Temporary deployment-only
test access may be needed for authenticated HTTP checks; keep it expiring and
revoke it afterward instead of disabling project-wide protection.

## Prepared private evidence

All preparation is complete under ignored `data/stage3-preview/hosted/`:

- `deployment-review.json`: target, file digests, scopes and approval state.
- `file-payloads.json`: source-only upload bytes; no env files or credentials.
- `candidate.env`: private runtime configuration, including the reduced payload.

The selected package is
`data/stage3-preview/packages/93dbc0eb-ee9d-4785-b96a-a01839972516/`.
No source upload or deployment has occurred in this checkpoint. No new code
tests were necessary because packaged bytes match the already-tested source.

Actual Vercel installation, runtime flush, Cloud ingestion from that runtime
and failed-delivery recovery remain open. A successful build alone will not
close those checks. The next action is blocked on explicit approval of the
credential transfer and Preview deployment scope above.
