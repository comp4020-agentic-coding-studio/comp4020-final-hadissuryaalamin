# Stage 3 checkpoint: GitHub CI evidence and hosted preflight

Date: 30 November 2026 (Australia/Sydney).

## Verified result

The owner published `stage3-evaluation-langfuse` to
`hadissuryaalamin/StayCrewV2`. The branch and CI both resolve to
`248c17d5d78e46f83db8b0865f9ee76ddd99bbef`. A separate remote read confirms
`main` remains at `7424519dd0dcabab4d6fbf4a0eace477783ebab7`.

[StayCrewV2 Preview checks, run 13](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/46311084391)
completed successfully. Every job step succeeded, including the report upload.
Decoded job logs confirm the following counts for each selector:

| Check | Legacy | LangGraph |
| --- | --- | --- |
| Unit and compiled runtime | 477/477, 57 files | 477/477, 57 files |
| PostgreSQL integration | 43/43 | 43/43 |
| HTTP/WebSocket contracts | 19/19 | 19/19 |
| Category evaluation | 36/36 | 36/36 |

Typechecking also passed. The artifact `stage3-scripted-evaluation`
(ID `15330540167`, ZIP size 7,013 bytes) was downloaded and inspected,
not merely listed. Its report is
`evaluation-b3734328-a9c0-4638-9cb5-58645eed64c8.json`:

- `complete: true`, `passed: true`, source commit `248c17d`, clean source tree.
- Database 7/7, claims 14/14, manual 4/4 and refusal controls 11/11 per selector.
- Exact reply agreement 36/36; dataset v1 digest
  `04ab37dfb315fe0de861094b41fe1008888c266da44c53699ad3de5a9c9b0824`.
- All 71 recorded input hashes match files read from the source commit's Git
  objects, independent of local line-ending conversion.
- `paidApiCalls: 0`, `tokens: null`, isolated local PostgreSQL and scripted model.

The report was generated at `2026-11-29T21:18:35.782Z`, which is
30 November in Australia/Sydney. CI does not establish live model quality,
Production performance or hosted trace delivery. The artifact has seven-day
retention. The downloaded ZIP, extracted JSON and verification summary are
preserved locally under ignored `data/archive/stage3-hosted-preflight/`.

## Hosting inspected without changes

The connected Vercel project is `staycrew-v2`, in workspace
`hadisssurya-1225`, with Node.js 24.x and the Fastify preset. Vercel
Authentication protection remains enabled for deployment URLs.

Its latest Production deployment is `dpl_A7PHZPHKpV7aCpAHYhEDNPppd15Q`,
READY at Stage 2 commit `b153a24b22a8e1239f9d0fd49d5c525da741d689`.
No Stage 3 deployment was created. Environment metadata was inspected with
decryption disabled; no values were printed. No Langfuse or
`ASSISTANT_TELEMETRY` configuration was listed for the project.

The old Preview environment still has database and application variable
entries. Their presence does not prove a usable or isolated database.
[The Preview retirement record](../guides/vercel-preview.md) says its database role
was disabled before the Production import. Keep it disabled.

Supabase project metadata identifies one active project named `StayCrewV2`
and one unrelated paused project. Neither was queried, resumed, modified or
repurposed. No dedicated active Preview database was identified.

The source explicitly disables Vercel Git deployments for `main` and
`stage3-evaluation-langfuse`. The historical Fly workflow remains unchanged;
its deployment path must be retired or separately addressed before a main
merge/publication. No workflow was dispatched or rerun by this checkpoint.

## Proposed hosted acceptance target

Use the existing Vercel project's protected Preview environment with a
dedicated PostgreSQL project containing only synthetic fixtures. Proposed
database name: `StayCrewV2 Stage3 Preview`, region Sydney, in the existing
owner-controlled organization. First verify the available plan/quota and
cost. Do not enable a paid plan, create a paid branch, or repurpose the paused
project implicitly.

The database project, fixture driver and Preview deployment do not yet exist.
This is a reviewed acceptance plan, not a deploy-ready package. The next
checkpoint is isolated database preparation, subject to the owner's approval.
After that, prepare and locally rehearse the fixture/model driver before
requesting a Preview deployment. Do not treat this checkpoint as authorization
to merge, deploy, change Production variables or transfer project secrets.

Required configuration for that later Preview:

- A restricted runtime role and existing migrations on the new database;
  fresh synthetic session/signing/seed secrets, with no Production copy.
- A branch-scoped Preview `DATABASE_URL` whose project and role are verified
  against the new target. Never reuse the retired connection or old acceptance
  script's post-import database target.
- `ASSISTANT_ORCHESTRATION=langgraph`, `ASSISTANT_TEST_STUB=0`, a reviewed
  loopback scripted model and synthetic Anthropic token; no paid-provider
  credential or external model fallback.
- `SLACK_TEST_STUB=1` and synthetic signed events. Use an injected failing sender
  to test delivery recovery; the no-op Slack stub alone cannot fail delivery.
- The existing Tokyo Langfuse destination and explicit opt-in, with any key
  transfer separately included in the eventual deployment scope. Keep default
  capture rules; the full-IO capability remains exclusive to the local demo.

Do not use `ASSISTANT_TEST_STUB=1` to prove assistant tracing: it returns before
the request span or SDK is created. Do not use a persistent SQLite file as a
replacement for hosted PostgreSQL. A narrow disposable probe could establish
only exporter/runtime behavior, not durable claim/job acceptance.

## Acceptance checks after preparation

1. Send unauthenticated requests and confirm the existing 401/403 boundaries.
   Authenticate synthetic accounts through the existing application flow.
2. Send a proposal and a separate confirmation for synthetic Unit 4 through
   the actual web route. Verify one committed claim, one consumed proposal
   and one usage record per assistant turn in the isolated database.
3. Check Langfuse independently after each HTTP response for request,
   generation, tool and finalization observations. Record trace identifiers,
   span parents, outcomes and token/latency semantics in private evidence.
   An HTTP 200 alone is insufficient.
4. Exercise signed synthetic Slack events and the real durable worker,
   including a failed send and recovery using the saved reply. Verify the
   retry causes no additional claim, model request or usage write. Preserve
   acknowledgement timings and worker/delivery spans.
5. Test bounded exporter failure without changing assistant responses or
   persisted state. Observe post-response export using the actual Vercel
   invocation; do not call shutdown or await app closure before the HTTP
   response and mistake that for background-flush evidence.
6. Capture a readable synthetic trace in the UI, preserve reports and then
   disable temporary access. Any Production rollout remains a separate step.

The application already registers its flush promise through `BackgroundTasks`
and `waitUntil`. [Vercel documents](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package)
that this extends the invocation lifetime within the function timeout; it
does not guarantee delivery through termination or network failure. Hosted
checks should demonstrate observed delivery, not claim zero trace loss.

## Scope and remaining evidence

This checkpoint changes documentation only. It closes the actual GitHub CI
evidence gap and specifies the hosted checks. It creates no database, service,
deployment, remote commit or pull request, sends no Slack message or Cloud
telemetry, makes no paid model call, and changes no Production setting.

Local Cloud trace evidence and the original screenshot remain valid. Newer
detailed trace UI review, hosted application lifecycle acceptance and a
Stage 3 Production rollout remain open. Historical live evaluation results
and frozen datasets/reports are unchanged.
