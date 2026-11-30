# Stage 3 checkpoint: hosted Preview tracing

Date: 30 November 2026 (Australia/Sydney).

The subsequent [delivery-retry checkpoint](stage3-hosted-delivery-retry-2026-11-30.md)
also verifies synthetic failed-send recovery. This receipt preserves the
earlier normal-path deployment and its evidence limits.

The isolated Vercel Preview now exports application traces to Langfuse Cloud
Tokyo. Four normal-path scenarios passed HTTP/business-state checks and
independent Observations API v2 read-back: 23 observations in total.
Production continues to serve Stage 2.

## Deployment and configuration

- Project: `staycrew-v2`, workspace `hadisssurya-1225` (Hobby).
- Preview: <https://staycrew-v2-ipjf3zyuq-hadisssurya-1225.vercel.app>.
- Deployment: `dpl_8tbVT5vH6vgbRTznNuxMDepVtbfw`, READY, Preview target.
- Source: `f9560dbb2901f9ec98ab39d7bdfe2697a0dc8812` plus the uncommitted
  Preview entrypoint fix described below. This is a source-file deployment;
  no commit, push, merge or Production promotion occurred.
- Database: the isolated, synthetic `pkfgxqnjozfjkfzsflpo` project, using its
  restricted login and verified TLS connection.
- Twenty-one environment variables target only Preview and branch
  `stage3-evaluation-langfuse`. Admin bootstrap values are blank.
- The real LangGraph assistant loop calls the local `scripted-replay` model.
  Slack uses the no-op sender. Paid model calls and real Slack sends: zero.
- Hosted tracing retains the default metadata/outcome capture policy.
  Full synthetic IO remains confined to the separately approved local command.

Automatic approval review initially rejected credential transfer. The owner
subsequently approved the exact project, branch, Preview target, database/test
secrets and Tokyo keys. The scoped installation then succeeded. See the
[preceding review](stage3-preview-deploy-review-2026-11-30.md).

The first build (`dpl_xtqqr15Rssg5CQy6fjPEZ91p5RhE`) failed because Vercel's
Fastify preset requires a direct framework import in its selected entrypoint.
The generated Preview loader now imports `fastify`; a regression assertion
checks the published entrypoint-detection pattern. The existing lazy application
import and configuration guards remain in place. The second build succeeded.
Production source, dependencies and migrations are unchanged.

## Verified requests and traces

| Scenario | Application result | Langfuse evidence |
| --- | --- | --- |
| Claim proposal | Unit 4 stays unclaimed; a pending proposal is created | 5 observations, `proposal_created` |
| Separate confirmation | Unit 4 belongs to the cleaner; proposal consumed | 5 observations, `claim_created` |
| Fictional SOP question | Admin-only wallet-return answer with one SOP source | 6 observations, retrieval and valid citation |
| Signed synthetic Slack event | HTTP 200 acknowledgement, durable job completes once | 7 observations, job and simulated `delivered` outcome |

Each selected trace has one root, resolvable parent links, completed
observations and two `scripted-replay` generations. No selected observation
has an ERROR level. Web observations were readable after their HTTP responses
without another site request to trigger export. This establishes ordinary
post-response export from this deployed runtime.

The hosted login used a synthetic Cleaner account. Unauthenticated `/api/me`
returned 401 and Cleaner access to the Admin property-create route returned
403. The Slack worker recorded one usage row, erased its saved payload/reply
and completed on its first attempt. Test-owned claim, proposal, job and usage
state was removed afterward. Final database counts match the fixture baseline:
four users, 31 SOP chunks, two original picks and no proposals, jobs or usage.

Two earlier harness receipts remain recorded as failures. The first expected
JSON in Slack's valid empty HTTP 200 acknowledgement; its body parser was
corrected. The second encountered a Langfuse read-API 429. A separate Slack-only
check and a later bounded, read-only observation query verified completion.
Those checks establish the final result without relabeling the failed receipts
or repeating business actions to obtain the final read-back.

## Access, verification and limits

Vercel Authentication stayed enabled. One temporary deployment-only access
token appeared in tool output; it was immediately revoked and replaced before
testing. The replacement was revoked after testing. A fresh request without
cookies or bypass headers returned a 302 to Vercel Authentication.

The Production alias still points to `dpl_A7PHZPHKpV7aCpAHYhEDNPppd15Q`.
An error/fatal log query for the successful Preview returned no matching logs
in the 30-minute window covering these tests.

Typechecking and 493 unit tests per selector passed after the loader fix.
The updated compiled local rehearsal passed 12 HTTP checks and six usage rows
per selector, restoring the fixture after each. The preceding source commit's
[GitHub CI run 14](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/46354056301)
passed its 493 unit, 43 PostgreSQL and 19 HTTP tests per selector, plus category
evaluation. That CI run predates the loader fix; no new GitHub run is claimed.

Private receipts remain under ignored `data/stage3-preview/hosted/`:
`deployment-review.json`, the original `smoke-*.json` reports,
`slack-check.json`, `api-review.json`, `final-metadata.json` and `final-check.json`.
The selected package and rehearsal pointers are in ignored
`data/stage3-preview/session.json`. Credentials and access tokens are excluded
from this checkpoint.

This closes normal-path synthetic Preview ingestion. New Cloud UI review,
hosted failed-send/retry recovery, cold/warm lifecycle characterization and
forced runtime termination remain open. No real-model quality, real Slack
delivery, lossless export guarantee or Stage 3 Production rollout is claimed.
