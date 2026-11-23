# StayCrew — Vercel + Supabase migration

## Objective and confirmed direction

Latest status, 23 November 2026: the existing Vercel project is connected to the
personal GitHub repository, CI passed, and the native Git Preview is READY.
[Hosted synthetic acceptance](migrations/hosted-acceptance-2026-11-23.md) passed
55 HTTP requests, including role boundaries, competing claims, rank demotion,
signed Slack processing, and manual recovery. The verified source snapshot was
restored independently again without data changes. Owner import access and target
export/restore passed. A separate Production candidate is staged without live
aliases; [real provider acceptance](migrations/production-provider-acceptance-2026-11-23.md)
passed six AI turns and two authorized Slack messages. Recurring recovery, the
private imported Admin credential, a final write-paused backup, final import and
export/restore, and Production cutover remain open.
Follow [the owner-guided Production setup](production-cutover.md).

Decision recorded on 22 November 2026: operate StayCrew as a personal project on **Vercel + Supabase**, retain the existing course data, and minimize recurring costs. This replaces the earlier tentative AWS/Lightsail-first hosting plan. AWS can be explored separately later.

Status (22 November 2026): source preservation, the authoritative backup, and the local PostgreSQL milestone are verified. The private [StayCrewV2 repository](https://github.com/hadissuryaalamin/StayCrewV2) retains the original history and four tags. The [production snapshot](backups/fly-v1-2026-11-22.md) has been rehearsed into PostgreSQL with all 189 rows and fields preserved. The app supports PostgreSQL through `DATABASE_URL`; see [the implementation record](migrations/postgresql-2026-11-22.md) and [operating guide](postgresql.md). Checks include 291 unit tests, 23 PostgreSQL integration tests, 19 HTTP/WebSocket contracts on each backend, and 28/28 replay messages per backend. The [durable-state implementation](serverless-state.md) now persists proposals and Slack jobs, registers background work, and refreshes browsers across instances. Local checks pass: 297 unit tests, 35 PostgreSQL integration tests, and 19 contracts per backend. Hosted background execution and scheduled recovery still need preview verification. Live model evaluation, hosted Supabase/Vercel configuration, and cutover remain open. Production still uses course Fly/SQLite and the existing Slack webhook.

```text
Browser + Slack → Vercel: frontend + Fastify backend → Supabase PostgreSQL
                                  ↓
                             Claude API
```

The existing HTML/CSS/JavaScript frontend and TypeScript/Fastify backend remain the application. Supabase initially supplies PostgreSQL; the existing Admin/Cleaner login can be retained. Supabase Auth is a separate optional change.

## Costs and limits

Pricing checked on 22 November 2026; verify quotas and applicable terms again before deployment.

| Component | Proposed starting plan | Practical limit |
|---|---|---|
| Application hosting | Vercel Hobby, $0 within plan limits | Confirm the app's usage and purpose fit the plan |
| Database | Supabase Free, $0 within plan limits | Currently 500 MB database storage and two active projects; projects pause after one week of inactivity |
| Claude API | Owner's own account, usage-based billing | Track usage separately from hosting and database costs |
| Domain | Provider subdomain initially | A purchased custom domain is optional |
| Backups | Export to owner-controlled storage | Any paid storage is additional; test restoring the export |

Sources: [Vercel Hobby](https://vercel.com/docs/plans/hobby), [Supabase pricing](https://supabase.com/pricing), [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing).

Measure the production database before selecting the Free plan. Free hosting does not imply free AI calls or unlimited availability.

## Current implementation to preserve

- Node.js 24 + TypeScript + Fastify; static frontend in `public/`.
- SQLite through `better-sqlite3`, with users, cleaners, reviews, properties, picks, and assistant usage.
- Two roles, signed session cookies, ranking rules, property slot caps, and database-enforced claim uniqueness.
- Shared business functions used by web pages, the assistant, and Slack.
- Proposed actions require confirmation. The v2 working tree stores versioned proposals and encrypted Slack jobs in the private database.
- A signed Slack webhook commits the job before acknowledgement, then registers supported background work; a private recovery endpoint drains retries.
- The browser uses authenticated polling for updates across instances. The legacy WebSocket endpoint remains available for local contracts.
- Existing Docker image, TypeScript/Vitest checks, and course-specific Fly deployment workflow.

These state and background-processing assumptions need adaptation before Vercel deployment. [Vercel supports Fastify](https://vercel.com/docs/frameworks/backend/fastify), but its [function filesystem is not persistent](https://vercel.com/docs/functions/runtimes#file-system-support). Uploading a writable SQLite file alongside the app is not a persistence solution.

## 1. Preserve the source and production data

- Record the source commit and preserve the existing course-submission tags and Git history in the destination personal repository.
- Tag the unchanged application baseline and capture its existing test results before changing the database.
- Treat the deployed Fly course database as the source. The local `data/app.db` is not evidence that the production data has been captured.
- Export a consistent SQLite backup using SQLite's backup facilities or a planned write pause; account for committed data in the WAL.
- Keep backups outside Git. Record counts for `users`, `cleaners`, `reviews`, `properties`, `picks`, and `assistant_usage`.
- Rehearse the transfer using an isolated database before the final production cutover.

## 2. Migrate SQLite to Supabase PostgreSQL

- Record the database/runtime decision in `docs/decisions/` before implementation, as required by `CLAUDE.md`.
- Create versioned PostgreSQL schema migrations and a one-time SQLite importer. Supabase uses PostgreSQL, so this target requires an engine migration.
- Replace synchronous `better-sqlite3` queries and transactions with PostgreSQL equivalents throughout the application. A new connection string alone is insufficient.
- Preserve primary keys, foreign keys, usernames, password hashes, ranks, review periods, timestamps, property names, picks, slots, Slack mappings, and usage records. Reset ID sequences after importing explicit IDs.
- Keep the existing login and role model initially. Changing `SEED_ADMIN_*` does not reset an imported admin; reset the known demo credential through an account-maintenance step.
- Preserve normalized property-name uniqueness and property/slot constraints. Test concurrent claims by different cleaners and competing requests for one cleaner's remaining capacity.
- Connect from the backend using a serverless-appropriate pool configuration. Supabase documents [transaction pooling for serverless functions](https://supabase.com/docs/guides/database/connecting-to-postgres).
- Keep database credentials on the server. Restrict public Data API access to application tables; add and test explicit access policies before enabling direct browser access.
- Compare counts, relationships, representative query results, and account sign-in after the rehearsal import.

## 3. Adapt state, Slack, and real-time updates

- Store pending proposals and Slack event processing state durably with expiry/idempotency rules so later requests can reach another instance.
- Preserve proposal ownership, the explicit-confirmation rule, and role authorization. Do not persist plaintext account passwords in proposal payloads.
- Replace the detached Slack reply promise with platform-supported background execution or a durable job mechanism. Keep fast webhook acknowledgement and verify completion after the response.
- Choose an update mechanism that coordinates across instances. [Supabase Realtime](https://supabase.com/docs/guides/realtime) is an option, subject to access controls compatible with the app's login model.
- Verify reconnect/data refresh, concurrent claim broadcasts, signature verification, duplicate Slack events, linked/unlinked users, and thread replies.
- Supabase also supports [pgvector](https://supabase.com/docs/guides/database/extensions/pgvector), but document ingestion and RAG follow the hosting migration.

## 4. Own configuration and deployment

- Create or select the personal repository; preserve the course repository as the historical source.
- Keep `pnpm check`: TypeScript typechecking, colocated unit tests, and running-server HTTP/WebSocket contracts. Adapt persistence fixtures and add meaningful migration/concurrency checks.
- Run checks for the personal repository's chosen visibility. Remove the course workflow's private-repository skip and replace its Fly deployment assumptions.
- Keep secret scanning. Separate course reflection/evidence checks from operational checks for the personal app.
- Link the personal repository to Vercel and deploy a preview first. Deploy production from a tested revision.
- Configure Supabase connection information, a stable `SESSION_SECRET`, the owner's Claude credential/model, and owned Slack credentials privately in the target environment.
- Use placeholder-only environment documentation. Keep `ASSISTANT_TEST_STUB` and `SLACK_TEST_STUB` limited to tests.
- Verify ownership of the Slack workspace/app. Preserve cleaner Slack IDs when retaining the workspace; remap them if changing workspaces.
- Write deployment, backup/export, restore, usage-monitoring, and shutdown instructions.

## 5. Verify and switch production

- Verify `/`, `/readme/`, both roles, sign-in, monthly reviews, ranks, slot caps, property claim/release, and all access boundaries.
- Run migration and concurrency checks against an isolated PostgreSQL database, then smoke-test the preview with the owner's real assistant and Slack setup.
- Plan a brief write pause for the final course backup and import. Account for writes made after the rehearsal snapshot.
- Validate the final import and independently owned environment before updating Slack's webhook, any selected domain, and the README's live URL.
- Verify persistence across function-instance replacement and redeployment, plus a database export/restore.
- Record cutover time and the final backup. Reconcile new writes before rolling back to the course environment.
- Remove public demo credentials from current setup instructions. Retain course documentation as history and describe the actual deployed architecture accurately.
- Retire course credentials and deployment triggers after successful verification. Removing course infrastructure itself is a separate ownership/scope decision.

## Delivery order

1. Personal repository, baseline, and authoritative course backup.
2. PostgreSQL schema, application query changes, importer, and data/concurrency tests.
3. Durable proposals/deduplication, Slack background processing, and cross-instance updates.
4. Vercel preview + Supabase project, private configuration, and rehearsal import.
5. Final data transfer, acceptance checks, production cutover, and operating instructions.
6. Afterwards: RAG, LangGraph, Langfuse, evaluation improvements, and the new operations feature in [plan.md](plan.md).

## Acceptance

- [x] Personal source repository and deployment ownership established; history retained
- [ ] Existing course data imported with IDs, relationships, accounts, reviews, ranks, picks, and Slack mappings verified
- [ ] Existing login and role boundaries preserved; private admin credential in use
- [x] Ranking and claim-race tests pass against PostgreSQL; hosted claim races, capacity, and rank demotion also pass
- [ ] Proposals, Slack retries, background replies, and real-time updates work across instances
- [ ] CI passes; preview verified; production URL and Slack webhook switched
- [x] Independent backup/export and restore verified (authoritative snapshot, SQLite restore and local PostgreSQL rehearsal)
- [ ] Free-plan limits, AI usage costs, deployment, rollback, and shutdown documented
