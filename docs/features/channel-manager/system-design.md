# Channel Manager (Channex): system design

**Status:** Drafted from approved Phase 1 PRD
**Date:** 15 December 2026
**Requirements:** [PRD.md](PRD.md), approved 15 December 2026 · [ADR 0013](../../decisions/0013-channel-manager-access.md)

This document defines how Phase 1 of StayCrew's Channel Manager works inside the existing Fastify, static HTML/CSS/JS, Vercel, and Supabase PostgreSQL architecture.

## 1. Goal and scope

Channel Manager links single-unit StayCrew properties 1:1 to Channex, lets Admins map OTA channels (Booking.com, Trip.com, Airbnb, Expedia) through an embedded Channex One-Time Token iframe, automatically ingests and acknowledges OTA booking revisions, recalculates and pushes authoritative unit availability (`0` or `1`) to prevent cross-OTA double-bookings, and provides Bookings and ARI Calendar screens for `admin` and `frontdesk`.

Phase 2 (sole-trader Cleaning Tasks `offered → taken → closed`), Phase 3 (OTA Guest Messaging & Reviews), Phase 4 (Multi-Role accounts), and Post-PMS Natural-Language Slack triggers across all roles are out of scope for Phase 1, while multi-room inventory is frozen (PRD §3, §11).

## 2. What exists today and shared touchpoints

Verified in the repository on 15 December 2026:

- [`src/db/types.ts`](../../../src/db/types.ts) and [`src/auth/session.ts`](../../../src/auth/session.ts) define `Role` (`admin`, `cleaner`, `storekeeper`, `purchasing`), resolved from `staycrew.users` on every HTTP request and `/ws` upgrade in [`src/build-app.ts`](../../../src/build-app.ts).
- `staycrew.properties` holds `id`, `name`, and `address`. Cleaner Preferred Property picks reference `staycrew.properties(id)` with `ON DELETE CASCADE`. Channel Manager extends properties via a companion `staycrew.cm_properties` table keyed by `property_id` so existing Preferred Property queries, SQLite compatibility, and Assistant tools remain untouched.
- [`public/session.js`](../../../public/session.js) and [`public/shell.js`](../../../public/shell.js) resolve `/api/session` before revealing protected pages, switch `admin` into feature sub-navigation when `document.body.dataset.role` specifies a sub-area (such as `"stocktake"`), and redirect unauthorized roles to their home destination.
- [`src/features/stocktake/`](../../../src/features/stocktake/) establishes the repository standard for PostgreSQL-only features: `onRequest` role guard first (`401`/`403`), PostgreSQL adapter check second (`503`), transaction-scoped advisory lock, append-only `*_events` table, and channel-agnostic actor-checked operations (`{ userId, role, via }`).

## 3. Architecture

```mermaid
flowchart LR
    PAGES[Channel Manager pages] -->|Cookie session JSON| ROUTES[Channel Manager routes]
    WEBHOOK[Channex webhook POST] -->|x-channex-webhook-secret| ROUTES
    CRON[Scheduled sync POST] -->|HMAC staycrew:channel-manager-sync:v1| ROUTES
    SLACK[Future Slack / Assistant tools] -.-> OPS[Channel Manager operations]
    ROUTES --> OPS
    OPS --> CALC[Pure availability & range compaction]
    OPS --> DB[(Supabase PostgreSQL staycrew.cm_*)]
    OPS <--> CX[ChannexClient port -> Channex Staging / Prod API]
```

All new domain code lives in `src/features/channel-manager/`:

| Module | Responsibility |
| --- | --- |
| `types.ts` | Zod request/query schemas, actor authorization (`ChannelManagerActor`), and shared JSON types (FR-02, FR-21) |
| `errors.ts` | Typed `ChannelManagerError` and `ChannelManagerAccessError` mapped to deterministic HTTP status codes and JSON bodies |
| `transaction.ts` | `requireChannelManagerDatabase` (`503 channel_manager_unavailable` on SQLite) and `withChannelManagerTransaction` using `pg_advisory_xact_lock(8020, 3)` |
| `events.ts` | Append-only writes to `staycrew.cm_events` plus `src/audit.ts` structured logging without secrets (FR-22, NFR-01) |
| `availability.ts` | Pure date arithmetic (`YYYY-MM-DD`), `[start, end)` night expansion, authoritative single-unit availability calculation, and contiguous date-range compaction (`date_from`..`date_to`) for batched Channex payloads (FR-12, NFR-03) |
| `channex-client.ts` | `ChannexClient` interface, `HttpChannexClient` (`fetch` with `user-api-key`, timeouts, structured error capture, defaulting to `https://staging.channex.io/api/v1`), and `InMemoryChannexClient` deterministic test double (NFR-01, NFR-02) |
| `accounts.ts` | `listFrontdeskAccounts` and `createFrontdeskAccount` (`admin` only, reusing `hashPassword`) (FR-01) |
| `properties.ts` | Property Channel Manager settings, Channex onboarding (create new or link existing Channex Property / Room Type / Rate Plan + initial 365-day ARI push), webhook registration, One-Time Token iframe URL minting, and full 365-day ARI resync (FR-04..FR-08, FR-20) |
| `bookings.ts` | Idempotent Booking Revisions Feed ingestion (`new`, `modified`, `cancelled`), commit-before-ACK guarantee, overbooking/conflict flagging, post-commit availability push + retry state recording, and Bookings list/detail queries (FR-09..FR-15) |
| `calendar.ts` | Calendar read model (bookings, manual blocks, effective availability, per-date rate/min-stay/stop-sell), Manual Block create/update/delete with overlap detection, and batched ARI rate/restriction updates (FR-16..FR-19) |
| `sync-auth.ts` | Constant-time webhook header verification (`CHANNEX_WEBHOOK_SECRET`) and scoped cron HMAC verification (`staycrew:channel-manager-sync:v1` with `CRON_SECRET`) (FR-09, NFR-01) |
| `routes.ts` | Fastify plugin mounting `/api/channel-manager/*`, `/api/webhooks/channex`, and `/api/internal/channel-manager/sync` |

`buildApp` in [`src/build-app.ts`](../../../src/build-app.ts) accepts an optional `channexClient?: ChannexClient` (created from environment variables in `src/server.ts` when `CHANNEX_API_KEY` is set, or injected in tests). When `channexClient` is absent (for example `CHANNEX_API_KEY` is not configured), local reads still work while routes that call Channex return `503 channex_unconfigured`.

## 4. Access control and shared updates

Follows [ADR 0013](../../decisions/0013-channel-manager-access.md):

1. Add `"frontdesk"` to `Role` in [`src/db/types.ts`](../../../src/db/types.ts), `SESSION_ROLES` in [`src/auth/session.ts`](../../../src/auth/session.ts), and `users_role_check` on `staycrew.users`.
2. Update [`public/session.js`](../../../public/session.js) and [`public/shell.js`](../../../public/shell.js):
   - `frontdesk` home destination: `/cm-bookings.html`, label: `"Frontdesk"`.
   - `frontdesk` navigation: **Bookings** (`/cm-bookings.html`), **Calendar** (`/cm-calendar.html`).
   - `admin` top-level navigation adds **Channels** (`/cm-bookings.html`). Inside Channel Manager pages (`data-role="channel-manager"`), `admin` sees the `channel-manager` sub-navigation: **Bookings** (`/cm-bookings.html`), **Calendar** (`/cm-calendar.html`), **Properties & OTAs** (`/cm-properties.html`), **Accounts** (`/cm-accounts.html`), and **Administration** (`/admin.html`) — matching the exact Stocktake navigation pattern.
3. Verify existing non-Channel-Manager guards reject `frontdesk` (`403` on Preferred Property, Assistant, Slack admin, and Stocktake; rejected `/ws` upgrade).

## 5. Data model (`supabase/migrations/20261215210000_channel_manager_v1.sql`)

All tables live in `staycrew` with RLS enabled, `backend_only` policy for `staycrew_backend`, `REVOKE ALL FROM PUBLIC`, and Data API role revocations (`anon`, `authenticated`, `service_role`). All `DATE` columns are queried as `column::text` (`YYYY-MM-DD`) so `node-pg` never converts calendar dates into timezone-shifted JS `Date` instances.

| Table | Key columns & constraints |
| --- | --- |
| `cm_properties` | `property_id bigint primary key references staycrew.properties(id) on delete cascade`, `currency text not null default 'AUD' check (currency ~ '^[A-Z]{3}$')`, `timezone text not null default 'Australia/Sydney'`, `base_rate numeric(12,2) not null default 150.00 check (base_rate > 0)`, `default_min_stay integer not null default 1 check (default_min_stay between 1 and 365)`, `check_in_time text not null default '15:00'`, `check_out_time text not null default '10:00'`, `channex_property_id text unique`, `channex_room_type_id text`, `channex_rate_plan_id text`, `channex_webhook_id text`, `connection_status text not null default 'not_connected' check (connection_status in ('not_connected', 'connected', 'sync_error'))`, `ari_sync_pending boolean not null default false`, `last_synced_at timestamptz(3)`, `last_error text`, `updated_by bigint references staycrew.users(id)`, `updated_at timestamptz(3) not null default clock_timestamp()`. Constraint: when `connection_status <> 'not_connected'`, `channex_property_id`, `channex_room_type_id`, and `channex_rate_plan_id` must all be non-null. |
| `cm_bookings` | `id bigint generated by default as identity primary key`, `property_id bigint not null references staycrew.cm_properties(property_id) on delete cascade`, `channex_booking_id text not null unique`, `latest_revision_id text not null`, `seen_revision_ids text[] not null default '{}'`, `ota_name text not null`, `ota_reservation_code text`, `status text not null check (status in ('confirmed', 'cancelled'))`, `last_revision_type text not null check (last_revision_type in ('new', 'modified', 'cancelled'))`, `check_in_date date not null`, `check_out_date date not null check (check_out_date > check_in_date)`, `arrival_hour text`, `guest_name text not null`, `guest_email text`, `guest_phone text`, `adults integer not null default 1 check (adults >= 0)`, `children integer not null default 0 check (children >= 0)`, `total_amount numeric(12,2) not null default 0 check (total_amount >= 0)`, `currency text not null`, `nightly_rates jsonb not null default '[]'::jsonb`, `notes text`, `has_conflict boolean not null default false`, `revision_updated_at timestamptz(3)`, `acked_at timestamptz(3)`, `created_at timestamptz(3) not null default clock_timestamp()`, `updated_at timestamptz(3) not null default clock_timestamp()`. Index on `(property_id, status, check_in_date, check_out_date)`. |
| `cm_blocks` | `id bigint generated by default as identity primary key`, `property_id bigint not null references staycrew.cm_properties(property_id) on delete cascade`, `start_date date not null`, `end_date date not null check (end_date > start_date)`, `kind text not null check (kind in ('maintenance', 'owner_stay', 'direct_booking', 'other'))`, `label text not null default ''`, `notes text`, `created_by bigint references staycrew.users(id)`, `created_at timestamptz(3) not null default clock_timestamp()`, `updated_at timestamptz(3) not null default clock_timestamp()`. Index on `(property_id, start_date, end_date)`. |
| `cm_ari_days` | `property_id bigint not null references staycrew.cm_properties(property_id) on delete cascade`, `ari_date date not null`, `rate numeric(12,2) check (rate is null or rate > 0)`, `min_stay_arrival integer check (min_stay_arrival is null or min_stay_arrival between 1 and 365)`, `stop_sell boolean not null default false`, `updated_by bigint references staycrew.users(id)`, `updated_at timestamptz(3) not null default clock_timestamp()`, `primary key (property_id, ari_date)`. (`null` rate or `min_stay_arrival` inherits `cm_properties.base_rate` / `default_min_stay`). |
| `cm_events` | `id bigint generated by default as identity primary key`, `at timestamptz(3) not null default clock_timestamp()`, `actor_id bigint references staycrew.users(id)`, `via text not null check (via in ('web', 'webhook', 'cron', 'slack', 'assistant', 'system'))`, `action text not null`, `property_id bigint`, `entity_type text not null`, `entity_id text not null`, `detail jsonb not null default '{}'::jsonb`. Append-only (`SELECT, INSERT` only for `staycrew_backend`). |

## 6. Business rules and Channex sync mechanics

### 6.1 Concurrency lock

Every Channel Manager mutation and booking sync runs inside `withChannelManagerTransaction`, acquiring `pg_advisory_xact_lock(8020, 3)` (`(8020, 1)` is account creation, `(8020, 2)` is Stocktake, `(8020, 4020)` is SQLite import). Network calls to Channex happen **outside** the PostgreSQL transaction whenever possible, or after local state is durably committed, so external HTTP latency never holds database locks across Supavisor connections:

1. **Booking Revision Ingestion (FR-09..FR-13):**
   - Step A (HTTP): Fetch unacknowledged revisions from `GET /api/v1/booking_revisions/feed`.
   - Step B (DB transaction per revision):
     - Look up `cm_properties` by `channex_property_id`. If unknown, log an ignored-property event and skip ACK so another environment/consumer is not stripped of PII.
     - Check idempotency & ordering against `cm_bookings` (`channex_booking_id`):
       - If `revision.id` is already in `seen_revision_ids`, treat as already stored (idempotent) and proceed directly to ACK if `acked_at` was not recorded.
       - If an existing booking has a newer `revision_updated_at` timestamp than the incoming payload, append `revision.id` to `seen_revision_ids` without overwriting newer state, then ACK.
       - Preserve previously captured unmasked `guest_email` / `guest_phone` / `notes` if a repeat or modified payload contains Channex's `***` mask.
       - Check overlap: for active (`new` or `modified`, non-cancelled) bookings, query whether any *other* `confirmed` booking or any `cm_blocks` row on the same `property_id` overlaps `[check_in_date, check_out_date)` (`existing_start < check_out AND existing_end > check_in`). Set `has_conflict = true` if so (FR-13). Also re-evaluate `has_conflict` on remaining overlapping bookings when a booking is modified or cancelled!
       - Upsert `cm_bookings`, set `cm_properties.ari_sync_pending = true`, record `cm_events`, and **COMMIT**.
   - Step C (HTTP): Only after Step B commits, call `POST /api/v1/booking_revisions/:id/ack` and stamp `acked_at` in `cm_bookings`.
   - Step D (Authoritative Availability Push): Compute effective availability (`0` or `1`) across the union of affected date windows (old dates + new dates) from committed PostgreSQL state, compact contiguous equal-availability dates into `{ property_id, room_type_id, date_from, date_to, availability }` ranges, and call `POST /api/v1/availability`. On success, clear `ari_sync_pending = false`, set `connection_status = 'connected'`, `last_synced_at = now()`, `last_error = null`. On failure, keep `ari_sync_pending = true`, set `connection_status = 'sync_error'`, and store the sanitized error message in `last_error` (AC-11).

2. **Manual Blocks (FR-17, FR-18):**
   - Inside `withChannelManagerTransaction`: validate `end_date > start_date`. Check if any `confirmed` booking on `property_id` overlaps `[start_date, end_date)` (`check_in_date < end_date AND check_out_date > start_date`) or another manual block overlaps; if a booking overlaps, reject with `409 booking_conflict` naming the conflicting stay (AC-09). Save/update/delete the block, mark `ari_sync_pending = true` if connected, record `cm_events`, and commit.
   - If the property is connected to Channex, push recalculated `POST /api/v1/availability` for the affected date range and update sync status.

3. **Rates & Restrictions (FR-19):**
   - Inside `withChannelManagerTransaction`: validate `start_date <= end_date` (inclusive calendar dates, capped to 366 days per edit), positive `rate` (if supplied), `min_stay_arrival` in `1..365` (if supplied), and `stop_sell` boolean (if supplied). Upsert `cm_ari_days` for each date in `[start_date, end_date]`, mark `ari_sync_pending = true` if connected, record `cm_events`, and commit.
   - If connected, read effective `(rate, min_stay_arrival, stop_sell)` for `[start_date, end_date]`, compact contiguous dates with identical `(rate, min_stay_arrival, stop_sell)` into `{ property_id, rate_plan_id, date_from, date_to, rate: "240.00", min_stay_arrival, stop_sell }` segments, and call `POST /api/v1/restrictions` (separate from availability per NFR-03).

4. **Property Onboarding & Full ARI Resync (FR-04..FR-08, FR-20):**
   - Onboarding supports two modes:
     - `mode: "create"`: creates a Channex Property (`title`, `currency`, `timezone`, `address`), a single-unit Room Type (`count_of_rooms: 1`, `occ_adults: 2`, `capacity: 2`, `room_kind: "room"`), and a Standard Rate Plan (`sell_mode: "per_room"`, `rate_mode: "manual"`).
     - `mode: "link"`: links existing `channex_property_id`, `channex_room_type_id`, and `channex_rate_plan_id` UUIDs from the user's Channex Staging/Production account.
   - Saves the UUIDs in `cm_properties` (`connection_status = 'connected'`), optionally registers the property webhook if `callback_url` + `CHANNEX_WEBHOOK_SECRET` are provided, and runs the 365-day Full ARI Resync (one compacted `/availability` batch + one compacted `/restrictions` batch starting from today in the property's timezone).
   - One-Time Token iframe (`POST /api/channel-manager/properties/:propertyId/iframe-token`, `admin` only): calls `POST /api/v1/auth/one_time_token` with `{ one_time_token: { property_id: channex_property_id, username: actor.username } }` and returns `{ iframe_url: "${appBaseUrl}/auth/exchange?oauth_session_key=${token}&app_mode=headless&redirect_to=/channels&property_id=${channex_property_id}" }`. `CHANNEX_API_KEY` never leaves the server (AC-03).

5. **Scheduled / Retry Recovery (`POST /api/internal/channel-manager/sync` & `POST /api/channel-manager/bookings/sync`):**
   - Pulls and processes `/api/v1/booking_revisions/feed`, AND for any connected property with `ari_sync_pending = true`, pushes a 365-day authoritative availability + restrictions resync so transient network failures self-heal automatically (FR-12, AC-11).

## 7. HTTP contracts

### 7.1 Signed-in routes (`/api/channel-manager`)

| Method & Path | Roles | Purpose |
| --- | --- | --- |
| `GET /properties` | `admin`, `frontdesk` | List all StayCrew properties with their `cm_properties` configuration and sync status (FR-04, FR-08) |
| `PUT /properties/:propertyId/settings` | `admin` | Update `currency`, `timezone`, `base_rate`, `default_min_stay`, `check_in_time`, `check_out_time` (FR-04) |
| `POST /properties/:propertyId/connect` | `admin` | Create or link Channex Property / Room Type / Rate Plan and push initial 365-day ARI (FR-05) |
| `POST /properties/:propertyId/webhook` | `admin` | Register/verify Channex webhook for the property (FR-06) |
| `POST /properties/:propertyId/iframe-token` | `admin` | Mint a 15-minute single-use Channex iframe URL for OTA channel mapping (FR-07) |
| `POST /properties/:propertyId/resync` | `admin` | Push authoritative 365-day availability and restrictions to Channex (FR-20) |
| `GET /bookings` | `admin`, `frontdesk` | List bookings with optional `propertyId`, `status`, `window` (`upcoming`, `current`, `checkouts`, `all`), `from`, `to`, `q`, `conflictOnly` filters (FR-14) |
| `GET /bookings/:bookingId` | `admin`, `frontdesk` | Read full booking detail including guest PII, nightly breakdown, notes, and sync timestamps (FR-15) |
| `POST /bookings/sync` | `admin`, `frontdesk` | Pull Channex Booking Revisions Feed, commit & ACK revisions, push affected availability, and retry pending ARI syncs (FR-09..FR-12) |
| `GET /calendar` | `admin`, `frontdesk` | Read calendar grid for `propertyId` and `[from, to]` (up to 62 days per view): daily availability (`open`, `booked`, `blocked`), rates, `min_stay_arrival`, `stop_sell`, bookings, and manual blocks (FR-16) |
| `POST /blocks` | `admin`, `frontdesk` | Create Manual Block `[start_date, end_date)` and push `availability = 0` (`409` on booking overlap) (FR-17) |
| `PUT /blocks/:blockId` | `admin`, `frontdesk` | Update Manual Block dates/kind/label/notes and push availability across old + new ranges (FR-18) |
| `DELETE /blocks/:blockId` | `admin`, `frontdesk` | Delete Manual Block and reopen unbooked nights on Channex (FR-18) |
| `PUT /ari` | `admin`, `frontdesk` | Batch-update `rate`, `min_stay_arrival`, and/or `stop_sell` for `propertyId` across `[start_date, end_date]` and push `/restrictions` (FR-19) |
| `GET /accounts` | `admin` | List `frontdesk` accounts (FR-01) |
| `POST /accounts` | `admin` | Create a `frontdesk` account (FR-01) |

### 7.2 Machine-to-machine routes

| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/webhooks/channex` | `x-channex-webhook-secret` == `CHANNEX_WEBHOOK_SECRET` | Trigger booking feed sync on Channex webhook push (FR-09) |
| `POST /api/internal/channel-manager/sync` | HMAC `staycrew:channel-manager-sync:v1` with `CRON_SECRET` | Scheduled feed pull + pending ARI retry (FR-09, FR-12) |

### 7.3 Error codes

| Status | Code | When |
| --- | --- | --- |
| `400` | `invalid_input` | Zod validation failure (includes `fields: [{ field, message }]`) |
| `401` | `Unauthorized` | Missing/invalid session cookie, webhook secret, or cron signature |
| `403` | `Forbidden` | Signed-in role not permitted for the route or operation |
| `404` | `property_not_found` / `booking_not_found` / `block_not_found` | Referenced record does not exist |
| `409` | `booking_conflict` / `block_conflict` / `name_taken` / `already_connected` | Manual block overlaps an active booking or block; duplicate username; duplicate Channex property binding |
| `422` | `property_not_connected` | Attempted Channex iframe/webhook/resync on an unconnected property |
| `502` | `channex_upstream_error` | Channex API rejected an interactive setup/iframe call (local ARI edits commit locally and return `200` with `sync_pending: true` + `sync_error` summary when upstream push fails, per AC-11) |
| `503` | `channel_manager_unavailable` / `channex_unconfigured` | Running on SQLite without PostgreSQL, or missing `CHANNEX_API_KEY` / `CHANNEX_WEBHOOK_SECRET` / `CRON_SECRET` |

## 8. Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHANNEX_API_KEY` | *(none)* | Server-only Channex `user-api-key` |
| `CHANNEX_BASE_URL` | `https://staging.channex.io/api/v1` | Channex REST API base URL (NFR-02) |
| `CHANNEX_APP_URL` | `https://staging.channex.io` | Channex web origin for `/auth/exchange` iframe URLs (NFR-02) |
| `CHANNEX_WEBHOOK_SECRET` | *(none)* | Shared secret verified on `POST /api/webhooks/channex` (NFR-01) |
| `CRON_SECRET` | *(existing)* | Shared secret for scoped scheduler HMAC signatures |

## 9. Requirement traceability

| Requirement / AC | Design coverage | Verification |
| --- | --- | --- |
| FR-01..FR-03, AC-01 | §4, §7.1, ADR 0013 (`frontdesk` role, `shell.js` / `session.js`, guards + direct operation checks) | Unit guard/session tests, `integration/postgres/cm-accounts.test.ts`, `spec/channel-manager-access.test.ts` |
| FR-04..FR-08, AC-02, AC-03 | §5 (`cm_properties`), §6.1.4, `properties.ts`, `channex-client.ts` | `integration/postgres/cm-properties.test.ts`, `spec/channel-manager.test.ts` |
| FR-09..FR-13, AC-04..AC-08 | §5 (`cm_bookings`), §6.1.1, `bookings.ts`, `availability.ts`, `sync-auth.ts` | `src/features/channel-manager/availability.test.ts`, `integration/postgres/cm-bookings.test.ts`, `spec/channel-manager.test.ts` |
| FR-14, FR-15 | §7.1 (`GET /bookings`, `GET /bookings/:bookingId`), `cm-bookings.html` | `integration/postgres/cm-bookings.test.ts`, browser/UI verification |
| FR-16..FR-20, AC-09..AC-11 | §5 (`cm_blocks`, `cm_ari_days`), §6.1.2–6.1.5, `calendar.ts`, `cm-calendar.html` | `integration/postgres/cm-calendar.test.ts`, `spec/channel-manager.test.ts` |
| FR-21, FR-22, NFR-01..NFR-05, AC-12 | §3 (`src/features/channel-manager/`), §5 (`cm_events`), range compaction, secret redaction, full regression suites | `pnpm typecheck`, `pnpm test:unit`, `pnpm check:postgres`, `pnpm eval --mode replay` |

## 10. UI and mockup brief (Step 3)

Reuse StayCrew's existing visual tokens in [`public/style.css`](../../../public/style.css) (`--green-900`, `--green-800`, `--green-50`, `--gold-400`, `--surface`, `--border`, `--danger-soft`, system typography, `.card`, `.pill`, `.topbar`, sidebar, and phone bottom tab bar in [`public/shell.js`](../../../public/shell.js)).

### Pages to add in `public/`

1. **`public/cm-bookings.html`** (`Admin` and `Frontdesk`, default landing page for `frontdesk` and Channel Manager):
   - Top summary bar: Count of properties actually connected to Channex out of all properties (for example 1 of 3), sync status indicator (Connected / Sync error banner with "Sync bookings now" button), and active conflict warning count if any overbooking exists.
   - Filter bar: Property selector, window tabs (`Upcoming`, `Current stays`, `Check-outs`, `All`), status filter (`All statuses`, `Confirmed`, `Modified`, `Cancelled`), custom date range, `Conflicts only` switch, and guest/OTA code search input.
   - Responsive Bookings list (desktop table, 390 px mobile stacked cards) showing Guest name + guest count, Property, Check-in → Check-out + nights, OTA badge (`Booking.com`, `Trip.com`, `Airbnb`, etc.) + reservation code, Total amount (`AUD 450.00`), and Status badge (`Confirmed`, `Modified`, `Cancelled`, plus high-contrast `Conflict` warning pill with icon when `has_conflict` is true).
   - Detail drawer on desktop (560 px side drawer over the list) and full screen on a phone, showing full guest contact info (email, phone), arrival hour, nightly rate breakdown, notes, and Channex revision / ACK timestamps.

2. **`public/cm-calendar.html`** (`Admin` and `Frontdesk`):
   - Property selector + date range navigator (Previous 14 days / Today / Next 14 days, 14-day desktop grid & mobile scrollable/agenda day cards at 390 px so there is no broken page overflow).
   - Each day cell displays: date & weekday, availability badge (`Open` green check, `Booked` blue stay badge with guest/OTA label, `Blocked` amber/slate lock badge with block reason, `Stop sell` red slash badge), effective nightly rate (`$185`), and minimum stay (`2n min`).
   - Action panels (accessible by keyboard and click):
     - **Update Rates & Restrictions**: date range `[From, To]`, Nightly Rate, Minimum Stay, Stop-sell toggle → calls `PUT /api/channel-manager/ari`.
     - **Block Dates**: date range `[Check-in / Start, Check-out / End)`, block type (`Maintenance`, `Owner stay`, `Direct booking`, `Other`), label/notes → calls `POST /api/channel-manager/blocks`, plus list of active blocks in view with Edit / Unblock buttons (Edit reuses the Block Dates form).

3. **`public/cm-properties.html`** (`Admin` only):
   - Lists every StayCrew property with its Channel Manager status (`Not connected`, `Connected`, `Sync error`), currency/timezone (`AUD · Australia/Sydney`), base rate, min stay, last synced time, and actions:
     - **Configure & Connect to Channex** modal/form (create new Channex entities or link existing Channex Property / Room Type / Rate Plan UUIDs, set currency, timezone, base rate, default min stay).
     - **Map OTA Channels** button (opens modal/panel embedding the Channex One-Time Token `<iframe>` for Booking.com / Trip.com / Airbnb mapping, with loading/error states when Channex is unconfigured or unreachable).
     - **Register Webhook** and **Full 365-Day Resync** actions.

4. **`public/cm-accounts.html`** (`Admin` only):
   - Mirrors [`public/stocktake-accounts.html`](../../../public/stocktake-accounts.html): lists `frontdesk` accounts and provides a validated create-account form (username, password) with inline error states (`username taken`).

### Mockup frames to export to `docs/features/channel-manager/mockups/`

Capture reference PNGs at desktop (`1440 x 900`) and mobile (`390 x 844`) viewports covering:
- `CM1-bookings-list-1440.png` & `CM1-bookings-list-390.png` (Bookings list with Trip.com & Booking.com stays, sync status, and conflict alert state)
- `CM2-booking-detail-1440.png` & `CM2-booking-detail-390.png` (Selected booking detail with unmasked guest contact & nightly rates)
- `CM3-calendar-ari-1440.png` & `CM3-calendar-ari-390.png` (ARI Calendar showing Open, Booked, Blocked, Stop-sell days + Rate/Block action forms)
- `CM4-properties-ota-1440.png` & `CM4-properties-ota-390.png` (Admin Channex property connection cards + OTA mapping iframe panel)
- `CM5-frontdesk-accounts-1440.png` & `CM5-frontdesk-accounts-390.png` (Admin Frontdesk account management)
- `CM1-bookings-states-390.png` (loading, empty and sync error states)
- `CM4-connect-form-1440.png` & `CM4-connect-form-390.png` (Configure & Connect to Channex dialog: create new, and link existing IDs)
- `CM4-ota-states-390.png` (OTA mapping iframe loading, error and not-configured states)
