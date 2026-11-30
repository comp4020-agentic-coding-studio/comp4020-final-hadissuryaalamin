# Stage 1 hosted rollout preparation — 25 November 2026

Status: completed after concrete owner approval. RAG, both migrations and 31
general SOP chunks are active in Production. See the authoritative
[completed release record](stage1-production-2026-11-25.md). The sections below
retain preparation/history details; no new Preview database/project was created.

An isolated build-only Preview was created with database/Claude endpoints
overridden to inactive loopback addresses. It grants no Preview access to
Production and is not a functional application acceptance environment.
Build `dpl_6kxZJHAi7DG8J2HwH1v8cyoaVu5i` completed READY at
`https://staycrew-v2-hwfbmquru-hadisssurya-1225.vercel.app`, with CPU-only ONNX
installation and TypeScript compilation successful. No runtime source query
was made there because its database endpoint is deliberately unavailable.

## Verified targets

- Existing Vercel project: `staycrew-v2`, Node 24, Fastify, Sydney region.
- Production Supabase project: `StayCrewV2`, Sydney, healthy. Before rollout only
  `20261122101111` and `20261122112245` were applied; both RAG migrations are now installed.
- The Production role remains restricted; the former Preview role remains
  disabled. Do not reuse that role or give Preview the Production connection.
- Supabase tools are available. The same organization quoted US$0/month for a
  separate project. That option was not used after the owner clarified the
  destination. Its unrelated inactive project was not restored or modified.

## Prepared inputs

The Vercel CLI 66.2.0 dry run selected 61 application/build files.
Allowlist and known-secret checks passed: required runtime files present,
private files absent and zero known credential matches. No source was pushed.
Private source hashes and the reviewed plan are under `data/stage1-rollout/`.
The existing `.vercelignore` excludes local models, credentials, test reports,
source documents and migration tooling from the application deployment.

Two additive owner migrations are ready:

1. `supabase/migrations/20261123182404_property_documents.sql`: pgvector,
   private `staycrew.doc_chunks`, backend SELECT only and RLS.
2. `supabase/migrations/20261124054817_general_cleaner_sops.sql`: nullable
   property IDs for general sources and a partial unique general-source index.

The [general manifest](../../knowledge/cleaner-sops/manifest.json) contains six
English SOP drafts, classified `fictional: true`. Local ingestion creates 31
chunks. Persist chunk text, vector(384), source, hash, model identity, fictional
flag and scope in PostgreSQL; the original Markdown remains in the repository.
Do not represent these drafts as approved real operating instructions.

The reviewed app also includes authenticated `POST /api/assistant/sources`.
It calls the same property/general scope guard as the assistant and makes no
answer-model call. This permits native hosted retrieval checks without spending
another paid Claude evaluation budget. Missing sessions are denied, forged role
inputs do not change the signed caller, and lookup failures fail closed.
TypeScript, 331 unit tests, 43 PostgreSQL tests and 19 HTTP/WebSocket contracts
passed after adding this route.

## Backup verification

A fresh read-only snapshot was exported and independently restored, preserving
every field, all eight RLS flags and policies. The archive is private at
`data/backups/supabase-production-ec5a4e52-a671-45cb-ae8d-6e5d7d139c2a/application.dump`,
30,565 bytes, SHA-256
`b32f1290dc919d95c0fa809497f5cf554b7a193283f4f26420bc54d25e1e724e`.
Snapshot counts: 6 users, 5 cleaners, 23 reviews, 41 properties, 15 picks,
105 usage rows, no pending proposals and 5 Slack jobs.

The first restore check using pg_dump 17.10 failed on the new internal
`pg_attver` column option. Using the locally pinned PostgreSQL 17.12 client
resolved the compatibility issue; the repeat backup/restore passed. No source
data was modified by either attempt. See the upstream
[attribute-versioning change](https://www.postgresql.org/message-id/E1xQQG1-000000003jI-2cdw%40gemulon.postgresql.org).

## Reviewed execution plan (completed)

1. Obtain the concrete Production release approval requested by automatic
   approval review: the two reviewed migrations, six fictional SOPs/31 chunks
   and the reviewed application release on the existing web/database targets.
2. Apply the two new migrations with the pinned Supabase CLI, preserving the
   repository's migration versions. A remote dry run confirmed exactly those
   two pending files and made no changes.
3. Run reviewed ingestion through the owner connection; verify all 31 general
   chunks, six sources, pinned model identity, runtime SELECT-only rights and
   denied Data API access. Verify existing business data and disabled Preview
   role remain intact. Keep all credentials in ignored files/environment only.
4. Stage a Production Vercel deployment with `--skip-domain`, inspect build
   status, authenticate with the existing account and check the protected
   source endpoint's cold/warm retrieval on the real hosted CPU. This does not
   call Anthropic. Verify no-session denial and existing app/recovery behavior.
5. Promote that exact tested Production build to `staycrew-v2.vercel.app`.
   Retain `dpl_CGuScPs6eKi5tLHfFrPSQ7Ywy4Gm` for application rollback. Keep
   the additive document table during an app rollback; do not roll back unrelated
   business data. Any new paid Claude smoke test needs a separately approved
   scope/budget; the earlier 12-case approval has been consumed. Outstanding
   retrieval/model-quality limits remain in the [live review](../../evals/stage1/live-review-2026-11-25.md).

The first Production staging command was not executed: automatic approval review
classified the prior authorization as general and required the concrete hosted
release to be reviewed, preferring an isolated Preview alternative first. That
safer build-only Preview reached READY. The owner then explicitly approved the
concrete release; migration, ingestion, Production activation and 14 public
acceptance checks completed. A later README-only promotion remains unapproved.

Keep main auto-deploy disabled and the old Fly machine stopped. Do not alter
existing accounts, claims, reviews, proposals, Slack jobs or recovery scheduling
as part of document ingestion. Never give the application role ingestion rights.

References checked on 25 November:

- [Supabase billing and paused-project limits](https://supabase.com/docs/guides/platform/billing-on-supabase)
- [Fastify on Vercel](https://vercel.com/docs/frameworks/backend/fastify)
- [Vercel Function bundle/resource limits](https://vercel.com/docs/functions/limitations)
- [Vercel source deployment API](https://vercel.com/docs/rest-api/deployments/create-a-new-deployment)
