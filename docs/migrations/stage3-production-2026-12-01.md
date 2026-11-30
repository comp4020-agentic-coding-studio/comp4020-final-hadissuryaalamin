# Stage 3 Production release

Date: 1 December 2026 (Australia/Sydney).

Stage 3 telemetry is enabled on the existing Production application. Login,
authentication, Slack signature, retrieval and empty-queue recovery checks
pass. Langfuse Cloud Hobby in Tokyo receives both read-only SOP retrieval
and a real owner-generated Slack request. The owner confirms the bot replied;
Cloud API read-back verifies model, tool and successful delivery observations.

## Released artifact

| Item | Verified result |
|---|---|
| Vercel project | `staycrew-v2`, `prj_FgoWDlK5zt90xufs9Jwo0FNywm1C` |
| Team | `team_3COfsZEoibqKxh8yhZILpLas` |
| Deployment | `dpl_6TcSbzMtxQk3UPKaD1Doh5nYfvpR`, Production, READY, `syd1` |
| Deployment host | `staycrew-v2-54t69x47w-hadisssurya-1225.vercel.app` |
| Public alias | `https://staycrew-v2.vercel.app` maps to this deployment |
| Source commit | `fd2fc291ce077d225f618172b2a9de49b536f66c` |
| CI | [Run 16 passed](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/46415279545) for that exact source |
| Source verification | All 66 remote source hashes match; zero omitted or extra files |
| Build | READY; build output reports 25 seconds before deployment-output upload |
| Rollback artifact | Previous Stage 2 Production deployment `dpl_A7PHZPHKpV7aCpAHYhEDNPppd15Q` |

The normal application/build/public allowlist was uploaded through the
authenticated Vercel API. No Preview driver, fault exporter, local data,
credentials, model cache, database tooling or test file was included. Source
hashes retain the actual artifact provenance. This release record and README
updates were written afterward and do not change the deployed inputs.

The connected deployment tool does not expose a skip-domain-assignment option.
Creation followed the accepted Preview tests and exact source/config review;
Vercel assigned the live Production alias when READY. This was not a staged
Production artifact tested before promotion. Independent alias reads confirm
the public domain uses the new artifact and the ordinary protected Preview
alias still uses its previous synthetic deployment.

## Configuration and data

Only four Production-scoped settings were added: `ASSISTANT_TELEMETRY=1`,
Tokyo `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`.
The owner saved the secret key directly as a write-only Secret in Vercel after
automatic approval review rejected agent transfer. No secret value was
committed or included in a source upload. That approval block is resolved by
the owner action and is not an outstanding release requirement.

Default capture is limited to allowlisted metadata, numeric usage/evidence
and generated outcomes. Raw conversations, graph state, tool payloads,
document text and credentials are excluded. The separate full synthetic IO
demo was not deployed or enabled.

Existing Production database/provider/Slack/session credentials, the LangGraph
selector and protection settings were retained. There was no database migration,
fixture reset, document ingestion, new scheduler or credential rotation.
Initial and final free-smoke counts are identical: six users, 15 picks, zero
pending proposals, zero active Slack jobs and 119 assistant usage rows.
The subsequent owner-generated Slack request incurs ordinary provider usage;
do not confuse that traffic with the earlier smoke's zero paid calls.
These counts are point-in-time observations, not values to enforce against
later user traffic.

## Post-release checks

Ten HTTP checks passed on the public Production alias:

- Public login page 200; unauthenticated account/recovery requests 401.
- Unsigned Slack event 401; correctly signed URL-verification challenge 200.
- Real Admin login and Admin-only summary endpoint 200; empty assistant input 400.
- Authenticated SOP source lookup 200, `status=ok`, one source, 19,079 ms
  including cold CPU retrieval. No paid answer-model call was made.
- Correctly signed empty-queue recovery 200 with `processed=0`.

The Cloud Observations v2 API independently returns one completed `RETRIEVER`
observation named `retrieval`, `status=ok`, `sourceCount=1`, with no generation
in that trace, matching the smoke request's time window.

The owner then sent "Apa saja properti yang tersedia?" in the connected Slack
channel and confirmed the bot replied in its thread. Cloud API read-back
verifies seven completed observations in one Slack trace: two live provider
generations, the `get_properties` tool and `delivered` outcome. No observation
is at error level. This establishes one real read-only Slack round trip with
tracing; it is not a broad model-quality evaluation, a claim-write test or a
visual Langfuse UI review. The agent did not send a Slack message.

The initial deployment-scoped runtime error/fatal query returned no records.
That is an initial observation window, not a continuing uptime guarantee.

The pre-existing `staycrew-slack-recovery` Cron job remains active every minute.
Its normalized command digest matches the reviewed definition; ten recent
executions succeeded with zero failures, and no work was queued at inspection.
The runtime database login cannot read the Vault view. No scheduler secret
transfer or probe installation was needed. The empty-queue check does not
repeat the earlier synthetic failed-delivery acceptance.

Private receipts remain under ignored `data/stage3-production/`: prepared source
manifest, confirmed environment metadata, deployment/source verification,
successful HTTP report, retrieval/Slack Cloud read-back and scheduler checks.
Do not publish these private files.

## Rollback and limits

If startup or post-release guards fail, roll Production traffic back to the
prior deployment above. Retain the PostgreSQL database and all legitimate
writes; no schema rollback or SQLite reimport applies. Existing artifacts
retain their own environment. Changing tracing configuration for a future
build does not alter an already deployed artifact.

Real claim writes should only be tested against a deliberately selected
disposable property/account. Live paid model-quality evaluation, actual Vercel
forced termination and exactly-once external Slack delivery remain outside
this release evidence. The Production release itself did not merge, push main,
activate Git auto-deployment or restart Fly.

The subsequent repository cleanup removes the historical Fly deploy job and
runs the current free checks on both pull requests and pushes to `main`.
The later course-artifact cleanup removes the assessment job and its evidence
files, retaining general secret scanning for private and public repositories.
Vercel Git auto-deploy remains disabled for `main` and the Stage 3
branch. Merging this code therefore updates Git and runs CI without releasing
another application artifact. The old Fly configuration is removed from the
working tree and remains available in Git history; no workflow can deploy it.
