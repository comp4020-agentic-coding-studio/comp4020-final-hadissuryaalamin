# Stage 3 checkpoint: hosted failed delivery and saved-reply retry

Date: 30 November 2026 (Australia/Sydney).

The synthetic Vercel Preview passed the requested failure case: confirmation
commits the Unit 4 claim, the simulated Slack send fails, and a later worker
invocation delivers the saved reply. Retry creates no additional claim,
assistant usage row or model generation. Langfuse API read-back verifies all
three job traces, with 16 observations in total.

## Preview-only implementation

The package generator replaces only the packaged `src/slack/client.ts` with
the synthetic sender in `scripts/stage3-preview/slack.ts`. The repository's
normal Slack client, worker, routes, migrations and application entrypoint
remain unchanged. The existing Preview guard still requires the isolated
database login, scripted model and disabled real Slack sender.

Ordinary synthetic thread IDs succeed without a network call. A signed event
whose ID and thread timestamp both equal `stage3-delivery-retry-<UUID>` uses
the actual durable job attempt number: the first send throws; the second
succeeds. Before either send, the simulator checks that the processing job's
encrypted input and saved reply match the send arguments. It keeps no
process-local failure counter, so a fresh sender can recover the same job.

The first hosted simulator exposed an unqualified PostgreSQL job lookup.
Its send failed again during retry, and that test remains a failed receipt.
The simulator now uses `staycrew.slack_jobs` explicitly for PostgreSQL.
The compiled rehearsal was extended to exercise failed confirmation and
recovery against the actual isolated PostgreSQL database. Its initial poll
also needed to distinguish a newly queued row from a failed first attempt;
the final poll waits for attempt 1 and a saved response. Both issues are
confined to the Preview testing tools.

## Deployed source and scope

| Setting | Verified value |
| --- | --- |
| Vercel project/workspace | `staycrew-v2` / `hadisssurya-1225` |
| Target | Preview, branch `stage3-evaluation-langfuse` |
| Deployment | `dpl_CBCDJbhgwo2qY4Gd4gs5T77joEDC`, READY |
| URL | <https://staycrew-v2-qr7g9beoc-hadisssurya-1225.vercel.app> |
| Source | `f9560dbb2901f9ec98ab39d7bdfe2697a0dc8812` plus uncommitted Preview entrypoint/sender fixes |
| Source package | Ignored `packages/38301db9-a271-4192-9875-6baab4e5b913/`, 73 files |
| Database | Isolated synthetic `pkfgxqnjozfjkfzsflpo` project |
| Configuration | Existing 21 branch-only Preview variables reused; no env changes |
| Production alias | Still `dpl_A7PHZPHKpV7aCpAHYhEDNPppd15Q` (Stage 2) |

There was no commit, push, merge, Production promotion, paid model call or
real Slack send. Each deployment-only test link was revoked after its run;
the final revocation returned zero remaining links. Project-wide Vercel
Authentication stayed enabled.

## Hosted sequence and evidence

| Step | Durable/application evidence | Langfuse evidence |
| --- | --- | --- |
| Proposal | Signed event acknowledged 200; pending proposal, Unit 4 unclaimed | 7 observations; `proposal_created`, simulated `delivered` |
| Confirm and fail send | Claim committed once; proposal consumed; job pending, attempt 1; encrypted reply saved | 7 observations; `claim_created`, then `delivery_failed` |
| Duplicate and early recovery | Same event does not create another job; unauthenticated recovery returns 401; signed recovery before due time processes zero | No additional model generations |
| Recover after natural 30-second backoff | Signed recovery processes one job; attempt 2 completes; saved payload/reply erased | 2 observations; `reusedReply=true`, simulated `delivered`; no model/tool observations |

The final hosted run started at 17:05:31 Sydney time. The failed job became
available at 17:06:05.913; recovery was requested at 17:06:06.027. The two
assistant requests produced four scripted generations and two usage rows.
Those counts did not increase during recovery. One Unit 4 claim remained
until the test explicitly cleaned up its own records.

Each trace has one root and resolvable parent links. The failed confirmation
has exactly two ERROR observations: its job and failed delivery. Its claim
tool still reports `claim_created`. The other two traces have no ERROR
observations. This makes the committed business action and failed outbound
reply distinguishable in the trace tree.

Test-owned jobs, claim, proposal and usage rows were removed. The synthetic
fixture returned to four users, 31 SOP chunks, two original picks and zero
proposals, jobs or usage rows. The failed earlier run is preserved separately.

## Validation and remaining checks

Typechecking and 495 unit tests pass per selector. Both orchestration modes
pass the compiled local rehearsal with 14 HTTP checks and six usage rows, including
PostgreSQL failure/recovery and fixture restoration. Local rehearsal makes
only its own test job due immediately; hosted verification waits the real
backoff. No new GitHub CI run is claimed for these uncommitted changes.

Private deployment, smoke, Langfuse API, unit and final-check receipts are
under ignored `data/stage3-preview/hosted-retry/`. Cloud capture retains the
default metadata/outcome policy; the new trace trees have not been visually
reviewed in the Cloud UI.

Recovery here was invoked through the existing signed drain endpoint. A
recurring scheduler and forced runtime termination remain unverified. This
does not establish real Slack delivery, live-model quality, exact-once
external delivery or a Stage 3 Production rollout.
