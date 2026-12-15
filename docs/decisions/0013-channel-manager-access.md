# 0013: Channel Manager roles, webhook, and cron access

**Status:** accepted

## The situation

Channel Manager Phase 1 ([PRD](../features/channel-manager/PRD.md)) adds one new internal staff role to StayCrew: **Frontdesk** (`frontdesk`), alongside two machine-to-machine trust boundaries: incoming Channex booking webhooks and the scheduled booking/ARI recovery sync.

[Decision 0002](0002-access-control.md) originally fixed the application at two roles (`admin`, `cleaner`), and [Decision 0012](0012-stocktake-access.md) extended `staycrew.users` to include `storekeeper` and `purchasing` while preserving the single-role-per-account invariant (`users.role`). Multi-role accounts remain deferred to Phase 4 of the Channel Manager roadmap.

This record defines the `frontdesk` and Channel Manager access rules while leaving all Preferred Property, Assistant, Slack, and Stocktake rules unchanged.

## The rules

| Channel Manager action | Admin | Frontdesk | Cleaner | Storekeeper | Purchasing |
| --- | --- | --- | --- | --- | --- |
| Read connected property statuses, bookings, and ARI calendar | yes | yes | no | no | no |
| Trigger booking feed sync (`POST /api/channel-manager/bookings/sync`) | yes | yes | no | no | no |
| Create, update, or delete Manual Blocks | yes | yes | no | no | no |
| Update per-date rates, `min_stay_arrival`, and `stop_sell` | yes | yes | no | no | no |
| Update property Channel Manager defaults, onboard/link Channex entities, register Channex webhooks, mint Channex One-Time Token iframe URLs, or trigger a full 365-day ARI resync | yes | no | no | no | no |
| Create or list `frontdesk` accounts | yes | no | no | no | no |
| Receive Channex webhook notifications (`POST /api/webhooks/channex`) | webhook secret only | no | no | no | no |
| Run scheduled recovery sync (`POST /api/internal/channel-manager/sync`) | scheduler HMAC signature only | no | no | no | no |

Outside Channel Manager:
- `frontdesk` receives `403` on Preferred Property, Cleaner rankings/reviews, Assistant chat/admin, Slack admin, and Stocktake routes, and its WebSocket `/ws` upgrades are rejected like `storekeeper` and `purchasing`.

## Where the server checks it

1. **Signed-in routes (`/api/channel-manager/*`):**
   - `channelManagerGuard(...roles)` wraps `requireRole(...roles)` as an `onRequest` hook so unauthenticated callers receive `401` and disallowed roles receive `403` before body parsing or PostgreSQL availability checks (`503 channel_manager_unavailable`).
   - Every domain operation in `src/features/channel-manager/` (`properties.ts`, `bookings.ts`, `calendar.ts`, `accounts.ts`) re-verifies `actor` permissions directly (`authorizeChannelManagerActor`), ensuring future natural-language Slack/Assistant tools cannot bypass route guards.
2. **Channex webhook (`POST /api/webhooks/channex`):**
   - Authenticates `x-channex-webhook-secret` against `CHANNEX_WEBHOOK_SECRET` using constant-time comparison (`timingSafeEqual`). Returns `503` when `CHANNEX_WEBHOOK_SECRET` is unconfigured and `401` when missing or invalid. Never trusts webhook payload contents as authoritative reservation data; the handler triggers the server's authenticated pull from `GET /api/v1/booking_revisions/feed`.
3. **Internal cron sync (`POST /api/internal/channel-manager/sync`):**
   - Authenticates `x-staycrew-timestamp` + `x-staycrew-signature` using `CRON_SECRET` and a dedicated canonical HMAC scope `staycrew:channel-manager-sync:v1` (60-second replay window), preventing signature replay across Slack recovery or Stocktake purge routes.

## Who did what

Every Channel Manager mutation and sync event appends one immutable row to `staycrew.cm_events` (`staycrew_backend` has `SELECT, INSERT` only — no `UPDATE` or `DELETE`) and writes one structured line via `src/audit.ts`. `CHANNEX_API_KEY`, `CHANNEX_WEBHOOK_SECRET`, passwords, and password hashes are never stored in `cm_events` or logged.

## What this costs

- **Five roles, one per account until Phase 4.** A person who acts as both Frontdesk and Cleaner or Storekeeper still uses separate accounts until Phase 4 introduces multi-role accounts.
- **Channel Manager requires PostgreSQL.** Like Stocktake, Channel Manager returns `503 channel_manager_unavailable` when the server runs against the legacy v1 SQLite adapter.
