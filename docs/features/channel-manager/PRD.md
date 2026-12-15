# Channel Manager (Channex): product requirements

**Status:** Approved by the client on 15 December 2026
**Date:** 15 December 2026

This PRD defines **Phase 1** of StayCrew's Property Management System (PMS) and Channel Manager integration powered by **Channex**. It establishes the foundation for connecting StayCrew properties to Online Travel Agencies (OTAs such as Booking.com, Trip.com, Airbnb, and Expedia), ingesting bookings automatically, preventing cross-channel double-bookings, and managing daily availability, pricing, and manual date blocks. A material change to these requirements needs the client's approval again.

## 1. Problem

Properties managed by the team are listed across multiple OTAs (for example Trip.com, Booking.com, and Airbnb). Without a central channel manager connected to StayCrew:

- A reservation made on one OTA (such as Trip.com) does not automatically block the same nights on other OTAs (such as Booking.com), risking double-bookings.
- Team members have no single screen inside StayCrew to check incoming reservations, guest arrival/departure dates, or channel origin across all properties.
- Blocking nights for maintenance, owner stays, or direct bookings, and updating nightly rates or minimum-stay rules, must be repeated manually on every OTA portal.
- Downstream operational workflows planned for StayCrew (starting with cleaner turnover tasks and later unified guest messaging) have no authoritative booking record to build on.

## 2. Objectives

- Connect single-unit StayCrew properties to Channex and map OTA channels without storing raw OTA credentials inside StayCrew.
- Ingest new, modified, and cancelled OTA reservations from Channex automatically, store guest and stay details durably before acknowledgement, and keep local availability authoritative.
- Automatically recalculate and push availability (`0` when booked or blocked, `1` when open) to Channex so a booking on one OTA blocks all other connected OTAs.
- Give **Admin** and a new **Frontdesk** role a unified Bookings view and an Availability, Rates & Restrictions (ARI) Calendar to inspect stays, block/unblock dates, and adjust nightly rates and minimum stay.
- Keep every business operation actor-scoped and channel-agnostic so later phases (sole-trader cleaning tasks, guest messaging, multi-role accounts, and natural-language Slack triggers for every role) build directly on the same domain operations.

## 3. Product roadmap across phases

The full PMS and Channel Manager vision is delivered in bounded phases (multi-room inventory is frozen outside this roadmap):

| Phase | Scope | Status |
| --- | --- | --- |
| **Phase 1 (this PRD)** | Channex single-unit property onboarding & OTA channel mapping (iframe), automatic booking revision sync + ACK, cross-OTA auto-blocking, ARI calendar (rates, min-stay, stop-sell, manual date blocks), and the `frontdesk` operational role (1 account = 1 role). | **In scope now** |
| **Phase 2** | **Cleaning Tasks (sole-trader workflow):** bookings automatically generate a Cleaning Task list per checkout/turnover with statuses (`offered` to cleaners → `taken` when accepted by a sole-trader cleaner → `closed` when cleaning is completed), followed later by allocation features. | Planned next |
| **Phase 3** | **Guest Communication & OTA Reviews:** unified guest messaging inbox in StayCrew via Channex Messaging API and OTA guest review sync. | Planned later |
| **Phase 4** | **Multi-Role Accounts:** allow a single user account to hold multiple roles across StayCrew (multi-room inventory remains frozen). | Planned later |
| **Post-PMS Slack Phase** | **Natural-Language Slack Operations for All Roles:** once the PMS and Channel Manager web features are complete, expose every role's actions (`admin`, `frontdesk`, `cleaner`, `storekeeper`, `purchasing`) through natural-language triggers in internal team Slack via Crew Assistant. | Deferred until PMS & Channel Manager features finish |

## 4. Users and permissions

| Role | Responsibility in Channel Manager (Phase 1) |
| --- | --- |
| **Admin** | Onboards and links StayCrew properties to Channex, opens the Channex OTA mapping iframe, creates `frontdesk` accounts, triggers manual full syncs, and can perform all Frontdesk operational actions |
| **Frontdesk** (new role) | Views all bookings and sync statuses, views the ARI calendar, blocks and unblocks dates (maintenance, owner stay, direct booking), and updates nightly rates, minimum stay, and stop-sell rules |
| **Cleaner** | Has no access to Channel Manager in Phase 1 (receives Cleaning Tasks in Phase 2) |
| **Storekeeper** | Has no access to Channel Manager |
| **Purchasing** | Has no access to Channel Manager |

Each user account continues to hold **one role** in Phase 1 (`admin`, `cleaner`, `storekeeper`, `purchasing`, or `frontdesk`). Access control decision [ADR 0002](../../decisions/0002-access-control.md) (previously amended by [ADR 0012](../../decisions/0012-stocktake-access.md)) must be updated with a new ADR defining the `frontdesk` role boundary. `frontdesk` cannot access Cleaner performance/reviews, Stocktake, property creation/deletion, Channex/OTA connection setup, or user account management.

## 5. Terms

| Term | Meaning |
| --- | --- |
| **Channex Property** | The remote property record in Channex linked 1:1 to a StayCrew property |
| **Room Type & Rate Plan** | Channex's required unit and pricing entities under a Channex Property. Because multi-room is frozen, each connected StayCrew property maps 1:1 to one single-unit Channex Room Type (capacity `1`) and one default Standard Rate Plan |
| **ARI** | Availability, Rates, and Inventory/Restrictions pushed from StayCrew to Channex per date |
| **Occupied night** | Any night in `[check_in, check_out)` — check-in date inclusive, check-out date exclusive (so a guest checking out on 15 Dec allows another guest to check in on 15 Dec) |
| **Booking Revision** | An unacknowledged event in Channex's `/api/v1/booking_revisions/feed` representing a `new`, `modified`, or `cancelled` OTA reservation |
| **ACK** | Acknowledgement (`POST /api/v1/booking_revisions/:id/ack`) sent to Channex **only after** StayCrew durably commits the booking and guest details in PostgreSQL (Channex masks guest PII after ACK) |
| **Manual Block** | Dates closed locally in StayCrew by Admin or Frontdesk (for maintenance, owner stay, or off-OTA direct booking) that set effective availability to `0` |
| **One-Time Token Iframe** | Channex's embedded channel-mapping UI launched with a single-use, 15-minute token scoped to one Channex property so Admin can connect and map Booking.com, Trip.com, Airbnb, etc. |

## 6. Main flows

### 6.1 Property onboarding and OTA connection (Admin)

```mermaid
flowchart LR
    PROP[StayCrew Property] -->|Admin enables Channel Manager| CX_PROP[Create or link Channex Property + default Room Type & Rate Plan]
    CX_PROP -->|Initial ARI push| ARI_INIT[Push baseline availability & rates]
    ARI_INIT -->|Admin opens Channels panel| TOKEN[Mint Channex One-Time Token]
    TOKEN --> IFRAME[Channex iframe: connect & map Booking.com, Trip.com, Airbnb]
```

### 6.2 Incoming OTA booking and cross-OTA auto-block

```mermaid
flowchart LR
    OTA[Guest books on Trip.com] --> CX[Channex records Booking Revision]
    CX -->|Signed/token webhook or scheduled feed poll| FEED[StayCrew fetches /booking_revisions/feed]
    FEED --> SAVE[Persist booking, guest PII & room nights in PostgreSQL]
    SAVE --> ACK[Send POST /booking_revisions/:id/ack to Channex]
    SAVE --> RECALC[Recalculate local availability for affected nights = 0]
    RECALC --> PUSH[Push POST /availability to Channex]
    PUSH --> BLOCK[Booking.com, Airbnb & other OTAs blocked for those nights]
```

- When a **modified** revision arrives (for example dates shifted from 10–13 Dec to 11–14 Dec), StayCrew updates the stored booking, recalculates both the previously held nights and the new nights (reopening 10 Dec if no manual block or other active booking covers it, and closing 13 Dec), acknowledges the revision, and pushes the updated availability range to Channex.
- When a **cancelled** revision arrives, StayCrew marks the booking `cancelled`, recalculates the released nights (reopening them to `1` unless covered by a manual block or another active booking), acknowledges the revision, and pushes the updated availability range to Channex.

### 6.3 Manual date blocks and daily ARI edits (Admin & Frontdesk)

1. Admin or Frontdesk selects a connected property and date range on the Calendar.
2. To **block dates** (for example maintenance, owner stay, or direct phone/WhatsApp booking), they enter the start date, end date, reason/type, and optional note. StayCrew checks for conflicts with existing active bookings, saves the block, sets effective availability to `0` for `[start_date, end_date)`, and pushes `POST /api/v1/availability` to Channex.
3. Removing a manual block recalculates those nights and reopens availability to `1` for any night without an active booking.
4. To **update pricing or restrictions**, they select a date or date range and update the nightly rate, `min_stay_arrival` (minimum nights), or `stop_sell` flag. StayCrew saves the per-date values and pushes `POST /api/v1/restrictions` to Channex.

## 7. Availability rule (Phase 1 single-unit)

For each Room Type (capacity = `1` in Phase 1) and calendar night `D`:

```text
effective_availability(D) =
  0  if at least one active (non-cancelled) booking covers night D
     OR at least one active manual block covers night D
  1  otherwise
```

- Night `D` is covered when `start_date <= D < end_date` (using check-in / check-out semantics).
- `stop_sell` is tracked as a rate-plan restriction in `/api/v1/restrictions` independently of unit inventory count, while manual blocks reduce physical unit availability (`0`) across all rate plans and channels.
- StayCrew never blindly increments or decrements remote counters; every availability push sends the recalculated authoritative state for the affected date range so out-of-order retries cannot accidentally reopen a booked night.

## 8. Functional requirements

Priority: **Must** is required for Phase 1. **Should** can be deferred if necessary.

### Access and accounts

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-01 | The Admin can create `frontdesk` user accounts (username and password) and view existing `frontdesk` accounts. | Must |
| FR-02 | The server enforces the role permissions in section 4 on every Channel Manager HTTP endpoint and operation (`401` unauthenticated, `403` forbidden role). | Must |
| FR-03 | Signing in as `frontdesk` opens the Channel Manager workspace directly and displays only Channel Manager navigation items (Bookings and Calendar). Admin sees Channel Manager alongside existing Admin areas. | Must |

### Property configuration and Channex onboarding

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-04 | Each StayCrew property can store Channel Manager settings: `currency` (default `AUD`), `timezone` (default `Australia/Sydney`), default check-in/check-out times (optional metadata for Phase 2), base nightly rate, and default minimum stay (default `1`). | Must |
| FR-05 | The Admin can connect an existing StayCrew property to Channex in one setup flow that either creates a new Channex Property (with 1 default single-unit Room Type and 1 Standard Rate Plan) or links to existing Channex Property / Room Type / Rate Plan UUIDs, then pushes an initial ARI horizon (at least 365 days ahead). | Must |
| FR-06 | The Admin can register or verify the StayCrew webhook subscription on Channex for connected properties so Channex notifies StayCrew when booking events occur. | Must |
| FR-07 | The Admin can open an embedded Channex Channel Mapping view inside StayCrew. The backend requests a fresh Channex One-Time Access Token scoped to that property and renders the Channex iframe URL without exposing `CHANNEX_API_KEY` to the browser. | Must |
| FR-08 | The Admin and Frontdesk can see each property's connection status (Not connected, Connected, or Sync error with last synced timestamp and last error summary). Only Admin can modify connection settings or launch the OTA mapping iframe. | Must |

### Booking ingestion, acknowledgement, and reconciliation

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-09 | StayCrew exposes a webhook endpoint for Channex booking notifications protected by a shared webhook secret/token (`CHANNEX_WEBHOOK_SECRET`), plus an authenticated internal/cron sync endpoint (`CRON_SECRET`) and a manual "Sync bookings now" action in the UI, all invoking the same idempotent Booking Revisions Feed processor (`GET /api/v1/booking_revisions/feed`). | Must |
| FR-10 | For each booking revision (`new`, `modified`, `cancelled`), StayCrew parses and durably commits the booking record in PostgreSQL — including Channex booking ID, revision ID, OTA source/channel name, OTA reservation code, status, property/room type, check-in date, check-out date, guest primary name, guest contact details (email, phone), guest count (adults/children), total amount, currency, nightly breakdown, and guest/OTA notes — **before** calling `POST /api/v1/booking_revisions/:id/ack`. | Must |
| FR-11 | Processing the same booking revision ID more than once is idempotent: it does not duplicate bookings, corrupt availability, or fail acknowledgement. Older revisions arriving out of order do not overwrite a newer revision already stored for the same booking. | Must |
| FR-12 | Immediately after committing a new, modified, or cancelled booking revision, StayCrew recalculates local availability for all affected nights (including old and new date ranges on modifications) and pushes `POST /api/v1/availability` to Channex. If the availability push fails transiently, the failed push is recorded as pending/retryable so sync recovery pushes the authoritative state. | Must |
| FR-13 | If a booking arrives from an OTA for nights that are already occupied locally (rare simultaneous OTA race condition), StayCrew still stores and acknowledges the booking, marks it with an **Overbooking / Conflict** warning flag visible to Admin and Frontdesk, and ensures availability remains `0`. | Must |

### Bookings workspace

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-14 | Admin and Frontdesk can view a Bookings list across all connected properties with filters for property, booking status (`confirmed`/`new`, `modified`, `cancelled`), date window (upcoming arrivals, current stays, checkouts, custom date range), and search by guest name or OTA booking reference. | Must |
| FR-15 | Selecting a booking displays its full details: property, OTA channel badge (for example Booking.com, Trip.com, Airbnb), OTA reservation code, booking status, conflict/overbooking badge if present, check-in and check-out dates, number of nights, guest name, email, phone, guest count, total price + currency, nightly rate breakdown, guest notes, and revision/sync timestamps. | Must |

### Calendar, pricing (ARI), and manual date blocks

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-16 | Admin and Frontdesk can view a multi-day Calendar per connected property (or multi-property timeline summary) showing for every date: effective availability (`Open` vs `Booked` vs `Blocked`), active booking guest/OTA bar, manual block bar, nightly rate, minimum stay, and `stop_sell` indicator. | Must |
| FR-17 | Admin and Frontdesk can create a Manual Block on a property for `[start_date, end_date)` with a category (`maintenance`, `owner_stay`, `direct_booking`, or `other`) and optional note/guest label. The server refuses a manual block that overlaps an active booking (`409` conflict) unless explicitly confirmed or until the dates are free, persists the block, updates local availability to `0`, and pushes `POST /api/v1/availability` to Channex. | Must |
| FR-18 | Admin and Frontdesk can edit or remove an existing Manual Block, which recalculates the affected nights and pushes updated availability to Channex. | Must |
| FR-19 | Admin and Frontdesk can update nightly rates, `min_stay_arrival` (integer >= 1), and `stop_sell` (boolean) for a selected date or date range (`[start_date, end_date]` inclusive of calendar dates). StayCrew validates values (positive rate, valid currency format, valid date range), stores the per-date ARI overrides, and pushes `POST /api/v1/restrictions` to Channex. | Must |
| FR-20 | Admin can trigger a "Full ARI Resync" for a connected property to push StayCrew's authoritative availability and rates/restrictions across the active horizon (365 days) to Channex. | Should |

### Shared domain architecture and auditability

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-21 | All Channel Manager reads and writes live in structured, role-checked, channel-agnostic operations under `src/features/channel-manager/` (accepting explicit actor identity and `via` channel metadata, with zero business rules inside HTTP route handlers) so future natural-language Slack / Assistant tools across all roles and Phase 2 Cleaning Task hooks invoke the exact same operations. | Must |
| FR-22 | Every property connection change, booking revision ingestion, manual block creation/removal, and ARI rate/restriction edit records an immutable audit/event row in PostgreSQL (actor or system trigger, action, target property/booking, summary payload, outcome, timestamp) and emits a structured application audit log without leaking API keys or raw secrets. | Must |

## 9. Non-functional requirements

| ID | Requirement |
| --- | --- |
| NFR-01 | `CHANNEX_API_KEY` and `CHANNEX_WEBHOOK_SECRET` remain server-only secrets. Neither secret, nor unmasked tokens intended only for server-to-Channex calls, is ever returned to the browser or written to logs. |
| NFR-02 | Target environment is configurable via `CHANNEX_BASE_URL` (defaulting to Channex Staging `https://staging.channex.io/api/v1` and corresponding staging iframe host during staging verification, switchable to Production via environment variables without code changes). |
| NFR-03 | Webhook handling and ARI pushes respect serverless execution constraints on Vercel: operations complete within request timeouts, separate availability pushes from restriction pushes per Channex best practices, and batch multi-day ranges into single Channex API payloads rather than per-day HTTP loops. |
| NFR-04 | Channel Manager pages work cleanly on desktop and mobile viewports (down to 390 px wide for checking bookings and blocking dates on a phone) without broken layout, meet WCAG 2.2 AA contrast, work by keyboard, and never convey status by colour alone. |
| NFR-05 | The user interface and documentation are in English (`en-AU`), consistent with the rest of StayCrew. |

## 10. Acceptance criteria

| ID | Criterion | Covers |
| --- | --- | --- |
| AC-01 | `admin` can access both setup/OTA-mapping and operational endpoints; `frontdesk` can access bookings, calendar, manual blocks, and rate/restriction edits but receives `403` on property Channex setup, OTA iframe token minting, full-account creation, Stocktake, and Cleaner performance routes; `cleaner`, `storekeeper`, and `purchasing` receive `403` on all Channel Manager routes; unauthenticated calls receive `401`. | FR-01, FR-02, FR-03 |
| AC-02 | When `admin` onboards a StayCrew property to Channex with default settings, StayCrew stores `AUD` and `Australia/Sydney` (or the chosen property currency/timezone), creates/links the Channex Property, 1 Room Type, and 1 Rate Plan, and pushes the initial 365-day ARI payload in batched requests. | FR-04, FR-05, NFR-03 |
| AC-03 | Requesting the OTA mapping panel as `admin` mints a Channex One-Time Access Token for that property and returns the iframe URL without exposing `CHANNEX_API_KEY`. | FR-07, FR-08, NFR-01 |
| AC-04 | Given an unacknowledged `new` booking revision in the Channex feed for check-in `2026-12-20` and check-out `2026-12-23` (3 nights: 20, 21, 22 Dec), running the sync (via webhook, cron, or manual sync button) stores the booking and unmasked guest contact details in PostgreSQL **before** calling `/ack`, marks nights `2026-12-20` through `2026-12-22` as availability `0` while leaving `2026-12-23` available (`1`) for next check-in, and pushes the updated availability to Channex. | FR-09, FR-10, FR-12 |
| AC-05 | Re-delivering the exact same webhook or re-reading an already stored booking revision ID creates no duplicate booking, preserves stored guest PII (even if Channex masks subsequent payloads), and leaves availability unchanged. | FR-10, FR-11 |
| AC-06 | When a `modified` revision moves a booking from `2026-12-20..23` to `2026-12-21..24`, night `2026-12-20` reopens to `1` (if unblocked), night `2026-12-23` becomes `0`, the booking record updates in place, `/ack` is sent after commit, and Channex receives the updated availability across `2026-12-20..24`. | FR-10, FR-11, FR-12 |
| AC-07 | When a `cancelled` revision arrives for `2026-12-21..24`, the booking status becomes `cancelled`, nights `2026-12-21..23` reopen to `1` except for any night covered by an active Manual Block, `/ack` is sent, and Channex receives the updated availability. | FR-10, FR-12 |
| AC-08 | If an incoming OTA booking overlaps an already booked or manually blocked night, StayCrew still commits and acknowledges the revision (preventing Channex `non_acked_booking` alerts), flags the booking as `conflict = true`, keeps availability at `0`, and displays the conflict warning in the Bookings list and detail view. | FR-13, FR-14, FR-15 |
| AC-09 | `frontdesk` creates a Manual Block (`maintenance`) for `2026-12-26` to `2026-12-28`: nights `26` and `27` become `Blocked` (`availability = 0`) and a batched availability update is sent to Channex. Attempting to create a Manual Block overlapping an active booking returns `409`. Deleting the Manual Block restores `availability = 1` and pushes to Channex. | FR-16, FR-17, FR-18 |
| AC-10 | `frontdesk` updates nightly rate to `240.00`, `min_stay_arrival` to `2`, and `stop_sell` to `false` for `2026-12-24..2026-12-31`: the Calendar displays the updated rate and minimum stay, and StayCrew sends a batched `POST /api/v1/restrictions` payload to Channex without altering physical availability counts. | FR-16, FR-19, NFR-03 |
| AC-11 | If Channex returns an HTTP error during an availability or restriction push, the local database state remains intact, the property/sync status clearly displays the pending retry / sync error state, and running retry/resync pushes the latest authoritative state to Channex. | FR-08, FR-12, FR-20 |
| AC-12 | All existing StayCrew checks (Preferred Property, Cleaner rankings, Assistant replay, Slack routes, and Stocktake) continue to pass without regression. | FR-02, FR-21 |

## 11. Out of scope for Phase 1

- **Cleaning Tasks & Cleaner offer/accept workflow** (`offered` → `taken` → `closed`) and cleaner allocation rules (Phase 2).
- **OTA Guest Messaging inbox and OTA Guest Reviews** via Channex (Phase 3).
- **Multi-role user accounts** (1 user holding multiple roles simultaneously — Phase 4).
- **Natural-language Slack triggers for all role actions** (saved as a dedicated unified phase once all core PMS and Channel Manager web features are complete; Phase 1 prepares for it via `FR-21` structured domain operations).
- **Multi-room / multi-unit hotel inventory** (`> 1` room type per property or inventory `> 1` per room type — frozen).
- **Payment processing, credit card vaulting/PCI handling, or guest invoicing** inside StayCrew (OTA payout/collection remains on the OTA; Channex PCI card tokens are not requested or stored in Phase 1).

## 12. Assumptions and constraints

- Each StayCrew property onboarded in Phase 1 represents a **single bookable whole-property unit** (1 StayCrew Property ↔ 1 Channex Property ↔ 1 default Room Type with capacity `1` ↔ 1 default Standard Rate Plan).
- Development and initial verification target **Channex Staging** (`https://staging.channex.io/api/v1`) using a server-configured `CHANNEX_API_KEY`. Automated unit, PostgreSQL integration, and running-server `spec/` tests will use a deterministic mock/fake Channex HTTP boundary so CI and local tests run offline without external network flakiness or live OTA mutations.
- Default currency is `AUD` and default timezone is `Australia/Sydney`, stored per property so individual properties in other currencies or timezones (for example `IDR` / `Asia/Makassar`) are supported without schema changes.
- Because Vercel runs serverless functions without persistent background workers, booking ingestion combines **Channex webhook push** (for immediate real-time blocking) with a **signed scheduled cron endpoint** (matching StayCrew's existing Supabase Cron pattern) and a manual UI sync trigger as a safety net for missed webhooks or transient Channex push retries.

## 13. Open questions (non-blocking for Phase 1 design, confirm before live Production cutover)

1. **Default base rate on onboarding:** When Admin first connects an existing StayCrew property to Channex, should Admin enter an explicit base nightly rate during the "Connect to Channex" dialog (recommended so dates never go live at an unintended placeholder price), with dates optionally defaulting to `stop_sell = true` until Admin/Frontdesk opens them, or go live immediately at the entered base rate? (Proposed default in Phase 1: Admin enters the base nightly rate in the onboarding modal and chooses whether initial dates start open or stop-sell.)
2. **OTA channels in Staging vs Production:** In Channex Staging, Channex provides a built-in Test Channel / OTA simulator for testing end-to-end bookings and ARI updates before connecting live Booking.com / Trip.com / Airbnb accounts in Production.
