# Stage 2 Production release — 26 November 2026

The owner requested making the locally accepted LangGraph orchestration live.
This record is being prepared for the existing `staycrew-v2` Vercel project,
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
default-handler loading mode. No paid API is used by these checks.

## Release status

Release preparation in progress. The prior Production deployment is
`dpl_GtkJ2FrEJTapYPLe82mChSMSNPay`. Successful build, remote source verification,
Production environment selection and alias mapping must be recorded before
calling this release active.

## Rollback and limits

Restore the prior READY deployment above for an application rollback. To use the
legacy implementation in this source version, set the Production selector to
`legacy` and rebuild; environment changes do not modify existing artifacts.

Scripted tests establish protocol/state contracts, not live Claude accuracy,
inference latency or token efficiency. A paid model re-evaluation needs a separate
approved scope and budget. The Stage 1 live report remains unchanged. The release
does not send Slack messages or claim successful real Slack delivery.
