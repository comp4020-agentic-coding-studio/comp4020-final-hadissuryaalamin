# Stage 2 Production release — 26 November 2026

The owner requested making the locally accepted LangGraph orchestration live.
LangGraph is active on the existing `staycrew-v2` Vercel project,
team `team_3COfsZEoibqKxh8yhZILpLas`, public alias
`https://staycrew-v2.vercel.app`, region `syd1`, Node 24 and Fastify.

## Scope and acceptance

Enable `ASSISTANT_ORCHESTRATION=langgraph` in Production only and release the
reviewed application source. Keep `legacy` as the checked-in default and explicit
fallback for subsequent requests; never replay a failed graph automatically.
Use the existing provider, business tools, authorization, proposal storage,
retrieval, citations and web/Slack interfaces. No database schema or data changes,
document ingestion, Preview access changes or old Fly restart are part of this release.

The local Stage 2 [comparison](../../evals/stage2/README.md) records both modes'
28/28 frozen scripted messages on SQLite and PostgreSQL with exact replies,
43 PostgreSQL tests, 19 HTTP/WebSocket contracts per database and selector,
and 29/29 retrieval checks per selector. The emitted-JavaScript acceptance test
also exercises authenticated graph/model/tool/finalization and single usage
persistence through a loopback scripted Anthropic server, including Vercel's
default-handler loading mode. TypeScript and 390 unit tests pass for each
selector. No paid API is used by these checks.

## Release status

| Item | Verified result |
|---|---|
| Deployment | `dpl_A7PHZPHKpV7aCpAHYhEDNPppd15Q`, Production, READY, `syd1` |
| Deployment host | `staycrew-v2-44uzsxvnk-hadisssurya-1225.vercel.app` |
| Source revision | `b153a24b22a8e1239f9d0fd49d5c525da741d689`, local commit |
| Public alias | `staycrew-v2.vercel.app` maps to this deployment |
| Runtime selector | `ASSISTANT_ORCHESTRATION=langgraph`, Production only, saved before the build |
| Source verification | All 63 remote file hashes match the reviewed package; no extra or omitted files |
| Build | Completed successfully; build log reports 20 seconds |
| Initial runtime error query | No error/fatal groups in the initial five-minute window; traffic may be idle |
| Rollback artifact | `dpl_GtkJ2FrEJTapYPLe82mChSMSNPay` |

The authenticated Vercel API uploaded the application/build allowlist and created
a Production deployment. Vercel assigned the public alias when it became READY;
the alias API independently confirmed the mapping. Source hashes include the
graph, shared limits, wrapper, pinned dependencies and unchanged frontend.
Differences in the RAG files and workspace configuration versus the previous
artifact are line endings only. No test files, local data, credentials, model
caches, source documents or database tooling were uploaded.

Only the new Production selector was changed; other environment-variable
identifiers/targets and deployment protection were retained. Main auto-deploy
remains disabled. No Git push, database operation, deployed-page fetch, browser
test, paid model call or Slack message was performed for this release. Build,
source, environment and alias checks verify activation, not a live assistant
round trip. Private receipts and source manifests are in `data/stage2-release/`.

This document and subsequent plan/ADR updates are release receipts committed
after the artifact was built; they do not change its application inputs.

## Rollback and limits

Restore the prior READY deployment above for an application rollback. To use the
legacy implementation in this source version, set the Production selector to
`legacy` and rebuild; environment changes do not modify existing artifacts.

Scripted tests establish protocol/state contracts, not live Claude accuracy,
inference latency or token efficiency. A paid model re-evaluation needs a separate
approved scope and budget. The Stage 1 live report remains unchanged. The release
does not send Slack messages or claim successful real Slack delivery.
