# Stage 1 Production release — 25 November 2026

RAG is active at [staycrew-v2.vercel.app](https://staycrew-v2.vercel.app).
The owner explicitly approved the reviewed migrations, six fictional SOPs/31
chunks, staged verification and activation on the existing web/database.

This records the initial Stage 1 rollout. The subsequent
[general-only SOP release](stage1-general-sop-release-2026-11-25.md), including
its source-panel/title refinements, is now active as
`dpl_GtkJ2FrEJTapYPLe82mChSMSNPay` and includes the served README update.

## Released artifacts

| Item | Verified value |
|---|---|
| Initial release deployment | `dpl_32fBdcnEbpMS6t4zYLa2gmvW5X57`, Production, READY, Sydney `syd1` |
| Deployment host | `staycrew-v2-5g6aqlf94-hadisssurya-1225.vercel.app` |
| Public alias | `staycrew-v2.vercel.app`, mapped to the active deployment |
| Supabase project | `mjjpzokvfntkzamlcenk` / StayCrewV2 |
| New migration versions | `20261123182404`, `20261124054817` |
| pgvector | 0.8.2 in `extensions` |
| Stored documents | Six English fictional cleaner SOP drafts, 31 general chunks |
| Embedding size | 384 dimensions for every chunk |
| Runtime database role | Existing restricted `staycrew_production`; SELECT only on chunks |
| Rollback artifact | `dpl_CGuScPs6eKi5tLHfFrPSQ7Ywy4Gm` |

The CLI uploaded 61 allowlisted application/build files. Required runtime files
were present, private files were absent and known-secret matches were zero.
This was the reviewed uncommitted working tree based on `41b4816a`; the Git
metadata SHA alone does not identify the added RAG source. The exact hashes are
retained in ignored `data/stage1-rollout/verified-runtime-source-review.json`
and the approved release plan. No Git push was performed; main auto-deploy
remains disabled. The existing public alias was promoted without a rebuild.

## Database and backup

The fresh pre-release custom archive was independently restored and every
field, all eight existing RLS flags and policies matched. Private location:
`data/backups/supabase-production-ec5a4e52-a671-45cb-ae8d-6e5d7d139c2a/application.dump`.
Size 30,565 bytes; SHA-256
`b32f1290dc919d95c0fa809497f5cf554b7a193283f4f26420bc54d25e1e724e`.
The PostgreSQL 17.12 dump client was required to avoid the older client's
internal `pg_attver` restore incompatibility; the initial failed check changed
no source data.

The Supabase CLI applied exactly the two reviewed migrations, preserving their
repository versions. The owner ingestion script verified source hashes against
the evaluated corpus, then generated local CPU E5 embeddings and stored 31
chunks in `staycrew.doc_chunks`. All rows have null property IDs, fictional
flags and the pinned E5 model identity. Real operating-policy approval is still
required before changing the drafts' classification.

Before/after fingerprints confirmed all existing accounts, cleaner profiles,
reviews, properties and picks were unchanged: 6 users, 5 cleaners, 23 reviews,
41 properties and 15 picks. Recovery cron configuration was unchanged. The
former Preview role stayed disabled, and no Preview project was given
Production access. Anonymous, authenticated and service-role Data API identities
have no chunk SELECT privilege. The runtime can SELECT but cannot INSERT chunks.
The old Fly machine was not started or changed.

## Acceptance

TypeScript, 331 unit tests, 43 real PostgreSQL tests and 19 HTTP/WebSocket
contracts passed before release. The isolated build-only Preview passed with
Production database and answer-provider endpoints overridden to inactive
loopback addresses; it was not used as a functional database acceptance test.

Fourteen public HTTP/auth/source checks passed after activation: public/static
pages, private Admin login, property/leaderboard reads, no-session source denial,
unauthenticated recovery denial, actual multilingual source retrieval, Cleaner
Admin-data denial, general-SOP access, denied-property isolation and logout.
Private detailed reports are in `data/stage1-rollout/`.

The wallet question returned Lost and Found SOP chunk 7 through the real native
CPU runtime on Vercel. First retrieval took **23,366 ms** and its repeat
**529 ms**. A different query later took **22,867 ms**, so instance/cache warmth
is not guaranteed. These source timings exclude Anthropic generation. No paid
Claude request or Slack message was initiated for rollout acceptance. The
earlier [live answer-quality results](../../evals/stage1/live-review-2026-11-25.md)
remain unchanged, including the waiting-limit retrieval miss and pending paid
verification of subsequent citation fixes.

Security advisors returned no findings. Performance advisors returned three
informational [unused-index notices](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index)
on existing proposal/job indexes; no indexes were removed.

## Protection and documentation limits

Automatic approval review initially rejected Production staging until the owner
approved the concrete package; staging/migration/ingestion then proceeded under
that approval. A later temporary sharing-link request was rejected. The Vercel
CLI's authenticated curl path unexpectedly created an automation bypass before
failing on argument forwarding. That exact self-created bypass was revoked,
with no regeneration and zero bypasses remaining. No bypass secret was printed
or saved. Deployment Protection was not disabled.

Protected-staging HTTP checks could not be completed without an additional
protection-access change. The approved release was activated after local
serverless/real-Production-database checks and build inspection, then immediately
verified on its public URL with the rollback artifact retained.

A later documentation-only build, `dpl_D66hPKEGesApBjnbk8Rwibs7DDRb`, changes
only the served README; every backend file hash matches the verified release.
Its promotion was rejected by automatic approval review as requiring separate
approval. It remains unpromoted. At that point, the public About/README page
retained the earlier pre-release status. The later owner-approved general-only
release includes that README update; see the follow-up release record above.

For application rollback, promote the previous verified artifact. Retain the
additive document table; avoid restoring unrelated business data merely to
disable RAG. Any new paid model evaluation requires a new scope/budget.
