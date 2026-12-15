# Channel Manager (Channex): implementation plan

**Date:** 15 December 2026
**Inputs:** [PRD.md](PRD.md) (approved 15 December 2026) · [system-design.md](system-design.md) · [mockups/README.md](mockups/README.md) · [ADR 0013](../../decisions/0013-channel-manager-access.md)

Keep this initial plan unchanged once execution begins. Any post-review fixes use `review-issues.md` and `fix-plan.md`.

## 1. Shared contracts and migration coordination

| Area | Shared files affected | Coordination rule |
| --- | --- | --- |
| Database migration | `supabase/migrations/20261215210000_channel_manager_v1.sql` | Forward-only migration. Updates `staycrew.users` role check to add `'frontdesk'`, adds `staycrew.cm_properties`, `staycrew.cm_bookings`, `staycrew.cm_blocks`, `staycrew.cm_ari_days`, `staycrew.cm_events` with `staycrew_backend` grants, RLS `backend_only` policies, and `anon`/`authenticated`/`service_role` revocations. |
| PostgreSQL test runner | `scripts/test-postgres.ts`, `integration/postgres/channel-manager-fixture.ts` | Truncate `cm_*` tables between DB integration tests and running-server `spec/` contracts so every suite starts from a clean state. |
| Authentication & roles | `src/db/types.ts`, `src/auth/session.ts`, `src/auth/*.test.ts` | Add `"frontdesk"` to `Role` and `SESSION_ROLES`. Keep `src/db/schema.ts` (v1 SQLite comparison schema) untouched. |
| App bootstrap | `src/build-app.ts`, `src/server.ts` | Register `channelManagerRoutes` with optional `channexClient?: ChannexClient` created from `CHANNEX_API_KEY` / `CHANNEX_BASE_URL` / `CHANNEX_APP_URL`. |
| Shared browser chrome | `public/session.js`, `public/shell.js`, `src/auth/browser-session.test.ts` | Add `frontdesk` destination (`/cm-bookings.html`), label (`"Frontdesk"`), `frontdesk` nav, and `admin` `"Channels"` nav + `"channel-manager"` sub-area nav. |
| Existing role-exclusion tests | `src/features/preferred-property/routes.test.ts`, `src/assistant/routes.test.ts`, `spec/assistant.test.ts`, `spec/realtime.test.ts`, `spec/session.test.ts`, `spec/stocktake-access.test.ts` | Assert `frontdesk` is refused (`403` / rejected `/ws` upgrade) on non-Channel-Manager routes alongside `storekeeper` and `purchasing`. |

## 2. Affected files

### New files

- `supabase/migrations/20261215210000_channel_manager_v1.sql`
- `src/features/channel-manager/types.ts` & `src/features/channel-manager/types.test.ts`
- `src/features/channel-manager/errors.ts`
- `src/features/channel-manager/transaction.ts`
- `src/features/channel-manager/events.ts`
- `src/features/channel-manager/availability.ts` & `src/features/channel-manager/availability.test.ts`
- `src/features/channel-manager/channex-client.ts` & `src/features/channel-manager/channex-client.test.ts`
- `src/features/channel-manager/sync-auth.ts` & `src/features/channel-manager/sync-auth.test.ts`
- `src/features/channel-manager/accounts.ts`
- `src/features/channel-manager/properties.ts`
- `src/features/channel-manager/bookings.ts`
- `src/features/channel-manager/calendar.ts`
- `src/features/channel-manager/routes.ts` & `src/features/channel-manager/routes.test.ts`
- `public/channel-manager/common.css`
- `public/channel-manager/api.js`
- `public/channel-manager/bookings.js`
- `public/channel-manager/calendar.js`
- `public/channel-manager/properties.js`
- `public/channel-manager/accounts.js`
- `public/cm-bookings.html`
- `public/cm-calendar.html`
- `public/cm-properties.html`
- `public/cm-accounts.html`
- `src/features/channel-manager/browser-pages.test.ts`
- `integration/postgres/channel-manager-fixture.ts`
- `integration/postgres/channel-manager.test.ts`
- `spec/channel-manager.test.ts`

### Modified files

- `src/db/types.ts`
- `src/auth/session.ts`
- `src/auth/session.test.ts`
- `src/auth/guards.test.ts`
- `src/auth/browser-session.test.ts`
- `src/features/preferred-property/routes.test.ts`
- `src/assistant/routes.test.ts`
- `src/build-app.ts`
- `src/server.ts`
- `public/session.js`
- `public/shell.js`
- `scripts/test-postgres.ts`
- `spec/session.test.ts`
- `spec/realtime.test.ts`
- `spec/assistant.test.ts`

## 3. Ordered tasks

| Task | Description | Covers |
| --- | --- | --- |
| **T01** | **Database migration & role extension:** Create `supabase/migrations/20261215210000_channel_manager_v1.sql` (`frontdesk` role check, `cm_properties`, `cm_bookings`, `cm_blocks`, `cm_ari_days`, `cm_events`, indexes, constraints, grants, RLS, Data API revocations). Add `"frontdesk"` to `src/db/types.ts` and `src/auth/session.ts`, and update unit role/guard tests. | FR-01, FR-02, FR-04, FR-10, FR-22, AC-01 |
| **T02** | **Core types, errors, transaction lock, and append-only events:** Implement `types.ts` (Zod schemas, `authorizeChannelManagerActor`), `errors.ts` (`ChannelManagerError`, `ChannelManagerAccessError`), `transaction.ts` (`requireChannelManagerDatabase`, `pg_advisory_xact_lock(8020, 3)`), and `events.ts` (`recordCmEvent` + `src/audit.ts` without secrets), with unit tests. | FR-02, FR-21, FR-22, NFR-01 |
| **T03** | **Pure availability, date arithmetic, and range compaction:** Implement `availability.ts` (`[start, end)` night enumeration, single-unit `0`/`1` availability calculation from active bookings + manual blocks, contiguous availability & restriction range compaction for batched Channex payloads) and `availability.test.ts`. | FR-12, FR-17..FR-19, NFR-03, AC-04, AC-06, AC-07, AC-09, AC-10 |
| **T04** | **Channex client & webhook/cron auth:** Implement `channex-client.ts` (`ChannexClient` interface, `HttpChannexClient` targeting `CHANNEX_BASE_URL` default `https://staging.channex.io/api/v1` and `CHANNEX_APP_URL` default `https://staging.channex.io` with `user-api-key`, and `InMemoryChannexClient` deterministic test double) plus `sync-auth.ts` (constant-time `x-channex-webhook-secret` check and scoped `staycrew:channel-manager-sync:v1` HMAC verifier) and unit tests. | FR-05..FR-09, NFR-01..NFR-03, AC-02, AC-03 |
| **T05** | **Frontdesk account operations & property onboarding/OTA iframe operations:** Implement `accounts.ts` (`listFrontdeskAccounts`, `createFrontdeskAccount`) and `properties.ts` (`listChannelProperties`, `updatePropertySettings`, `connectPropertyToChannex` in `create` or `link` mode with initial 365-day ARI push, `registerPropertyWebhook`, `createPropertyIframeToken`, `resyncPropertyAri`). | FR-01, FR-04..FR-08, FR-20, AC-01..AC-03, AC-11 |
| **T06** | **Booking Revisions Feed ingestion, commit-before-ACK, conflict detection & booking queries:** Implement `bookings.ts` (`syncBookingRevisions` across `new`/`modified`/`cancelled`, durable PostgreSQL commit before `/ack`, PII preservation against `***` masks, out-of-order revision guard, `has_conflict` flagging and re-evaluation, post-commit availability push & `ari_sync_pending` retry recovery, `listBookings`, `getBookingDetail`). | FR-09..FR-15, AC-04..AC-08, AC-11 |
| **T07** | **Calendar read model, Manual Blocks, and ARI rate/restriction updates:** Implement `calendar.ts` (`getPropertyCalendar`, `createManualBlock` with `409 booking_conflict` / `block_conflict` check, `updateManualBlock`, `deleteManualBlock`, `updateAriDays` with separate batched `/restrictions` push). | FR-16..FR-19, AC-09..AC-11 |
| **T08** | **Fastify routes & app wiring:** Implement `routes.ts` (`/api/channel-manager/*`, `POST /api/webhooks/channex`, `POST /api/internal/channel-manager/sync`) with `401` → `403` → `503` guard ordering, wire into `src/build-app.ts` and `src/server.ts`, add `routes.test.ts`, and update non-Channel-Manager route tests to verify `frontdesk` refusal. | FR-02, FR-09, FR-21, AC-01, AC-12 |
| **T09** | **Shared shell & Channel Manager web pages:** Update `public/session.js` and `public/shell.js` (and `src/auth/browser-session.test.ts`). Build `public/channel-manager/{common.css,api.js,bookings.js,calendar.js,properties.js,accounts.js}` and `public/{cm-bookings,cm-calendar,cm-properties,cm-accounts}.html` matching the mockups at 1440 px and 390 px (every icon comes from `StayCrew.icon(name)`: add the registry icons of [docs/guides/ui-icons.md](../../guides/ui-icons.md) to `ICONS` in `public/shell.js` unchanged, and give each page nav item the icon named in `mockups/README.md`), plus jsdom unit tests in `src/features/channel-manager/browser-pages.test.ts`. | FR-03, FR-07, FR-08, FR-14..FR-19, NFR-04, NFR-05 |
| **T10** | **PostgreSQL integration & running-server contract suites:** Add `integration/postgres/channel-manager-fixture.ts` and `integration/postgres/channel-manager.test.ts` (schema/RLS checks, onboarding, commit-before-ACK order, idempotency, modifications/cancellations, conflict flag, manual block 409, ARI updates, upstream failure recovery), wire `CM_TABLES` truncation into `scripts/test-postgres.ts`, and add `spec/channel-manager.test.ts` + `frontdesk` boundary checks in `spec/`. | AC-01..AC-12 |
| **T11** | **Verification & visual review:** Run `pnpm typecheck`, `pnpm test:unit`, `pnpm check:postgres`, `pnpm eval --mode replay`, and capture live browser screenshots of all four Channel Manager screens at `1440 x 900` and `390 x 844` to compare against `docs/features/channel-manager/mockups/`. | AC-01..AC-12, NFR-04 |

## 4. Verification commands

- `pnpm typecheck` — zero TypeScript errors across `src/`, `spec/`, `integration/`, `scripts/`, and `evals/`.
- `pnpm test:unit` — all unit and jsdom browser component tests pass (including new Channel Manager unit & UI suites).
- `pnpm check:postgres` — disposable PostgreSQL migrations, RLS/grants verification, `integration/postgres/*.test.ts`, and running-server `spec/*.test.ts` HTTP/WebSocket contracts pass.
- `pnpm eval --mode replay` — 28/28 scripted Assistant replay scenarios pass without regression.
