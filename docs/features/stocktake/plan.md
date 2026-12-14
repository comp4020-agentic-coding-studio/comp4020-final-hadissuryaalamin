# Stocktake: implementation plan

**Status:** Approved by the owner on 12 December 2026  
**Author:** Astra (Codex). Opus applied the corrections in [plan-review.md](plan-review.md), because Codex had reached its usage limit  
**Date:** 12 December 2026

## 1. Scope and sources

**Decision on 12 December 2026:** the owner skipped workflow stage 5, the visual check against the mockups. Nobody compares screenshots with the PNGs. This means layout differences from the mockups, such as spacing, colours and wrapping, will not be caught by a person or a model. The browser tests still check behavior and the measurable requirements: no sideways scrolling at 390 px, keyboard order, labels and 44 px touch targets.

Build the complete approved Stocktake feature, including the requirements marked Should. No requirement is deferred by this plan.

Use these sources in this order:

1. [PRD.md](PRD.md): approved requirements and acceptance criteria.
2. [system-design.md](system-design.md): business rules, data model, operations, HTTP contracts and failure handling.
3. [Mockups](mockups/README.md): visual references.
4. [Review log](plan-opus-review-log.md): known risks to verify.

All S1–S16 PNGs were opened at both 390 px and 1440 px. The supplied state variants and the chosen [S2-B reference](mockups/options/S2-B-one-at-a-time-390.png) were also inspected. Rejected options A and C are not implementation references. The superseded plan was not used.

Where a task has parts, such as T02a and T02b, the plain number T02 means all of them.

The feature includes:

- Admin management of items, suppliers, categories, High TO and Stocktake accounts.
- Scheduled shared counts, saved entries, prefills, confirmation, area photos and corrections.
- Supplier requests, replacement, approval, rejection and dropped lines.
- Supplier-confirmed reductions, evidence, receipts and Short findings.
- Count history, request history, item photos and photo retention.
- A private starting-data import and replacement of the nine legacy tables.
- Shared access changes needed to introduce Storekeeper and Purchasing safely.

Slack Stocktake actions, Expenses, automatic supplier ordering, soiled linen, multiple stores, transfer lists, manual extra order quantities and browser CSV uploads remain outside scope.

This is a planning deliverable. No files, databases, packages or hosted services were changed. Verification commands below are instructions for implementation, not checks already run.

## 2. Questions for the owner

No open question blocks implementation. Q1 and Q2 must be answered before launch. Do not silently amend the PRD.

| ID | Question or conflict | Recommendation | Blocks |
| --- | --- | --- | --- |
| Q1 | Are the count units correct for items sold in packs? This is PRD open question 1. | Confirm the supplied units before launch. Keep counts and requests in the same unit. Purchasing converts to supplier packs outside StayCrew. | Production launch |
| Q2 | Is the initial 10% Capital Linen weekend increase sufficient? This is PRD open question 2. | Confirm the initial value before launch. Retain the editable supplier setting. | Production launch |
| Q8 | Which suppliers and PAR values should fill the missing starting data? | Import the approved blanks unchanged. Complete them through Catalogue when the owner supplies values. Do not invent values. | Not a launch blocker unless the owner decides otherwise |
| Q9 | What is the current counting process and baseline duration? | Record the baseline privately. Use count start and submission timestamps for the four-week comparison, noting that elapsed time includes pauses. | Success-measure reporting, not implementation |

### Settled during review

The PRD and system design now contain these answers. They override any mockup that differs.

| Was | Answer |
| --- | --- |
| Q3 | A delivery is added to a nonblank Storage value in the open count. A blank value stays blank. The line gets a new revision and must be confirmed again. Nothing is cleared. |
| Q4 | A stale save is refused with `line_changed`. The page shows both values for a fresh check. |
| Q5 | `GET /today` returns `addable_items`: active items not in the open count, with ID, name, category, unit and photo. |
| Q6 | `latest_request_id` is null when the supplier has no pending request. The page says so and returns to Orders. The old request keeps its PO number and shows Replaced. |
| Q7 | The No supplier list is read-only for Purchasing, by the owner's decision. It has no Approve, Drop or Reject controls, and the server refuses all three. |

## 3. Repository baseline and setup

The repository already contains the application. Do not initialize another project or introduce a frontend framework.

| Verified file | Existing behavior and implication |
| --- | --- |
| [package.json](../../../package.json) | Node 24, pnpm 11.9.0, Fastify, static HTML, PostgreSQL, Zod and Vitest are already present. There is no browser-test dependency. |
| [build-app.ts](../../../src/build-app.ts) | Registers feature plugins and static assets. Its session hook currently trusts the cookie role. Raw WebSocket upgrades bypass Fastify guards. |
| [Session handling](../../../src/auth/session.ts), [guards](../../../src/auth/guards.ts) | Only Admin and Cleaner are accepted. Guards re-read cookies. Malformed cookie decoding can throw. |
| [Accounts](../../../src/auth/accounts.ts), [PostgreSQL accounts](../../../src/auth/postgres.ts) | Cleaner creation inserts both a user and a cleaner. Stocktake accounts must insert only a user and reuse password hashing. |
| [Database types](../../../src/db/types.ts), [PostgreSQL adapter](../../../src/db/postgres.ts) | `Role` has two values. Transactions already pin a client and support post-commit callbacks. New feature SQL should use qualified `staycrew` tables and bound parameters. |
| [SQLite schema](../../../src/db/schema.ts) | SQLite permits only the existing two roles. Stocktake remains PostgreSQL-only; do not build a second Stocktake schema. |
| [Preferred-property routes](../../../src/features/preferred-property/routes.ts) | Property and leaderboard reads currently accept any signed-in account. |
| [Assistant routes](../../../src/assistant/routes.ts), [tool context](../../../src/assistant/tools/context.ts), [tool lists](../../../src/assistant/tools/schemas.ts) | Assistant routes refresh the database role, but the Assistant context and tool lists support only Admin and Cleaner. Narrow access before entering the Assistant. |
| [Assistant client](../../../src/assistant/client.ts), [graph](../../../src/assistant/graph.ts) | Web and Slack share `runAssistant`. Keep orchestration here. Add no Stocktake tools in this release. |
| [Slack worker](../../../src/slack/worker.ts) | Resolves a cleaner only when generating a response. A cached response can bypass that lookup. Recheck access before every delivery attempt. |
| [Realtime registry](../../../src/realtime/broadcast.ts) | Stores sockets without user identity. Add identity so account deletion can close that user’s sockets. |
| [Audit helper](../../../src/audit.ts) | Writes log lines, not permanent database history. Stocktake needs its own transactional events as well. |
| [shell.js](../../../public/shell.js), [existing pages](../../../public/) | Navigation and role labels assume two roles. Several pages infer Admin from `/api/me` returning 404. Replace that inference with `/api/session`. |
| [realtime.js](../../../public/realtime.js) | Polls property and leaderboard endpoints every ten seconds. Stocktake needs its own visible-page refresh behavior, not these endpoints. |
| [Migrations](../../../supabase/migrations/) | The nine legacy tables remain in migration history. No current application references to those tables were found in the inspected source. Preserve the historical migrations. |
| [PostgreSQL tests](../../../integration/postgres/migration.test.ts) | One suite currently creates roles and applies migrations itself. It also asserts that there are 18 tables. Share setup before adding suites. |
| [PostgreSQL runner](../../../scripts/test-postgres.ts) | Starts disposable PostgreSQL, then a running application for HTTP and WebSocket contracts. |
| [Vitest configs](../../../vitest.unit.config.ts) | Unit tests include `src`, `scripts` and `evals`. [HTTP tests](../../../vitest.config.ts) use `spec/**/*.test.ts`; [database tests](../../../vitest.postgres.config.ts) run serially under `integration/postgres`. |
| [Application CI](../../../.github/workflows/preview-checks.yml) | Runs typecheck, unit and PostgreSQL checks for both Assistant modes, plus Stage 3 evaluation. [Secret scanning](../../../.github/workflows/checks.yml) is separate. |

**Branch:** all work happens on `feat/stocktake`, which includes `main` at `2d55d01`. The reorganized `src/features/` structure was merged there on 12 December 2026. Branch parallel tasks from `feat/stocktake` and merge them back into it. Only the finished feature goes to `main`, because merging there deploys to Production.

Implementation setup:

1. Use the pinned Node and pnpm versions.
2. Install locked dependencies with `pnpm install --frozen-lockfile`.
3. Use Docker Desktop for `pnpm check:postgres`.
4. Use synthetic local data and an injected in-memory image store during development tests.
5. Keep private import files and deployment configuration outside committed artifacts.
6. Run the baseline checks before editing. Record pre-existing failures separately.

## 4. Implementation boundaries

### Feature ownership

Business operations belong in [src/features/stocktake](../../../src/features/stocktake/). HTTP handlers validate requests, resolve the actor, call an operation and translate its result.

Keep these design modules:

- `types.ts`
- `schedule.ts`
- `calculation.ts`
- `catalogue.ts`
- `counts.ts`
- `requests.ts`
- `images.ts`
- `routes.ts`

Small supporting files may hold accounts, storage transport, event recording, the shared transaction helper, request queries and purge scheduling. They remain inside Stocktake.

Each public operation accepts the database, input and trusted actor `{ userId, role, via }`. It checks permission itself. It returns structured data and can be tested without HTTP.

### Access contract

| Capability | Admin | Storekeeper | Purchasing | Cleaner |
| --- | :---: | :---: | :---: | :---: |
| Read counts, requests and attached evidence | Yes | Yes | Yes | No |
| Read full Catalogue and manage it | Yes | No | No | No |
| Count, photograph, submit and discard eligible counts | No | Yes | No | No |
| Record deliveries | No | Yes | No | No |
| Approve, drop, reject and reduce confirmed quantities | No | No | Yes | No |
| Create Stocktake accounts | Yes | No | No | No |

Authentication precedes the PostgreSQL availability response. Signed-out callers receive 401; disallowed roles receive 403. An allowed Stocktake action on SQLite receives `503 stocktake_unavailable`.

`GET /api/session` returns `{ user_id, username, role }`. Database identity is authoritative. Guards must not overwrite it with the role from the cookie.

Existing property and Assistant access stays limited to Admin and Cleaner. Assistant usage stays Admin-only. Scheduler and Slack webhook routes retain their own authentication.

### Data and transaction contract

Create the ten tables specified in design §5:

`stocktake_suppliers`, `stocktake_categories`, `stocktake_settings`, `stocktake_items`, `stocktake_counts`, `stocktake_count_lines`, `stocktake_requests`, `stocktake_request_lines`, `stocktake_images`, and `stocktake_events`.

Preserve these invariants:

- One open count across Storekeepers.
- At most one nondiscarded regular count per date.
- One pending request per supplier, including one No supplier holding request.
- A unique item within each request.
- Sequence-issued count revisions that are never reused.
- Unique active item names, ignoring case.
- At least one order day per supplier.
- PAR at most 99,999; entered quantities at most 999,999; stored quantities up to 2,000,000,000.
- Confirmed quantity between zero and requested quantity.
- Append-only events for the runtime role.
- Private schema access, RLS and explicit Data API revocations.

Reserve one Stocktake advisory transaction lock. Every relevant mutation takes it before checking mutable state. This includes Catalogue changes, High TO, count edits, photos, submission, request decisions, adjustments, receipts and image attachment/deletion.

Upload object bytes outside this lock. Attach or revoke their metadata under it. Keep permanent events in the business transaction. Emit the corresponding audit log after commit.

### Calculation and lifecycle contract

Use the design’s integer arithmetic:

`effective_par = ceil(par × (100 + high_to_pct + cover_pct) / 100)`

`shortage = max(0, effective_par − shelf − storage − incoming)`

The server owns these calculations. Count responses and save responses include the preview fields. The browser shows pending or stale preview state while awaiting a response; it does not implement a second order formula.

The count’s Sydney date is fixed at creation. A late submission retains that date. An open count blocks starting another.

A correction requires a submitted regular count on that date. It starts empty, needs at least one added item and needs no new area photos. Only an open correction or an empty regular count may be discarded.

Submission:

1. Replays the stored result if already submitted.
2. Rejects discarded, empty or incomplete counts.
3. Requires every included line to be confirmed and every required area to have a usable photo.
4. Reads current settings and incoming quantities, then saves calculation snapshots.
5. Recalculates eligible counted items and preserves untouched pending lines with their original snapshots.
6. Removes an eligible item’s old pending line from every supplier before adding its fresh shortage.
7. Leaves off-day and later-follow-up lines unchanged.
8. Replaces affected pending requests without modifying approved requests.
9. Saves the complete response for exact replay.

Changing an item’s effective supplier marks a pending item for follow-up. This includes assignment, reassignment, supplier deactivation and reactivation. Transfer happens through a fresh count on the new supplier’s order day.

A new supplier request gets a new sequence number. A replaced request retains its old PO number. The holding request has none.

Receipts finish entered lines once. Blank lines remain incoming. Short is based on confirmed quantity, otherwise requested quantity. A shortfall is no longer incoming. Overdelivery is accepted and added to stock.

Confirmed quantities can only decrease. Zero closes an unfinished line. No later increase may restore quantities already eligible for reordering.

## 5. Layout, responsive behavior and states

### Shared layout

At 1440 px, preserve the approximately 264 px sidebar, top bar, pale page background and white cards. At 390 px, use the compact brand header, 16 px side spacing and bottom role navigation.

Stocktake navigation:

- Storekeeper: Count, Orders, History.
- Purchasing: Orders, History.
- Admin Stocktake area: Orders, History, Catalogue, Accounts.
- Admin also retains a clear route back to existing administration.

Phone action bars sit above navigation and account for the safe area. Add enough content padding that neither controls nor validation messages are covered. Inputs remain visible when the keyboard opens.

Use the existing 56 rem shell breakpoint as the starting point. Collapse wide count layouts earlier when needed. The intermediate widths are implementation assumptions; the 390 px and 1440 px references are acceptance targets.

| Screen and reference | 390 px layout | 1440 px layout | Required states |
| --- | --- | --- | --- |
| **S1 — Count not started** ([phone](mockups/S1-count-not-started-390.png), [desktop](mockups/S1-count-not-started-1440.png)) | Date and due-count card, order-day information and incoming reminder in one column. Start action above navigation. | A restrained content column beneath the heading; substantial whitespace. Start action follows the summary. | Loading, due items, nothing due, resume existing count, nonblocking incoming reminder, unavailable service. |
| **S2 — Count in progress** ([phone](mockups/S2-count-in-progress-390.png), [desktop](mockups/S2-count-in-progress-1440.png)) | All items, search and Not counted controls above progress. One item photo/name card. Shelf and Storage steppers stack vertically. Stock vs PAR card follows. Previous/Confirm and next/Review remain reachable above navigation. | Category navigation on the left, current item and preview in the middle, All items panel on the right. Review and save state appear near the header. | Loading, blank first count, prefilled/unconfirmed, confirmed, saving, saved, not saved/retry, conflict, no photo, High TO, cover, zero PAR, missing PAR, correction, delivery requires recheck. |
| **S2 — All items** ([reference](mockups/S2-all-items-390.png)) | Bottom sheet with dimmed backdrop, close control, search/filter and photo rows. A row jumps to the item. | Persistent right-hand panel in the supplied desktop PNG. | Counted checks, unconfirmed rows, empty search, add active item not due. |
| **S3 — Area photos** ([phone](mockups/S3-count-photos-390.png), [desktop](mockups/S3-count-photos-1440.png)) | Two-column grid of nine named areas. Review action at the bottom. | Three-column grid. Review action near the heading. | Empty, uploading/progress, uploaded, failed/retry, replace/remove, storage unavailable. Corrections explain that new photos are unnecessary. |
| **S4 — Review** ([phone](mockups/S4-ready-390.png), [desktop](mockups/S4-ready-1440.png)) | Readiness summary, notices and stacked item cards. Each card includes the required quantities and Edit. Back and finish actions above navigation. | Summary and notices above a full table with Item/supplier, Shelf, Storage, On hand, Incoming, PAR, Result and Edit. | Not ready with named missing items/areas; ready; saving blocks submission; correction; stale line; submission error. Results are only OK, Order N or No supplier. |
| **S5 — Count result** ([phone](mockups/S5-count-result-390.png), [desktop](mockups/S5-count-result-1440.png)) | Supplier sections stack. PO/status headers wrap. Done action remains reachable. | Supplier groups use two columns where space permits. | Requests created, no shortage, No supplier, mixed order days, off-day shortage with next order date, replayed result. |
| **S6 — Orders** ([phone](mockups/S6-orders-list-purchasing-390.png), [desktop](mockups/S6-orders-list-purchasing-1440.png)) | Search and status tabs above request cards. Purchasing starts on Pending. Storekeeper has the supplied All view. | Full-width table with PO, supplier, item count, date and status. Selecting a row opens its request. | Loading, empty, pending, incoming, partly received, history, rejected reason, refresh failure. |
| **S7 — Pending request** ([phone](mockups/S7-request-pending-390.png), [desktop](mockups/S7-request-pending-1440.png)) | Quantity cards with per-line Drop controls and required reasons. Approve/Reject actions above navigation. | Calculation table, increase notices and actions near the heading. Drop and reject forms expand below the relevant content. | Pending, drop reason missing, reject form, No price, No supplier (read-only), replaced, replaced with no newer request, already decided, approved success and manual supplier-placement reminder. |
| **S8 — Incoming request** ([phone](mockups/S8-request-incoming-390.png), [desktop](mockups/S8-request-incoming-1440.png)) | Requested/confirmed quantities, reasons, evidence and Adjust controls in cards. Adjustment is a focused form with quantity, reason and optional image. | Table with adjustment details and evidence. Adjustment form appears beneath it as shown. | Incoming, reduced, zero/closed line, invalid increase, missing reason, image uploading/failed/expired, already finished, saving/success. |
| **S9 — Receive delivery** ([phone](mockups/S9-receive-delivery-390.png), [desktop](mockups/S9-receive-delivery-1440.png)) | Expected quantity and received input share each row. Short appears below. Save action above navigation. | Narrower receipt form with aligned quantity inputs and header action. | Blank untouched lines, partial selection, zero, overdelivery, Short confirmation, duplicate/stale receipt, saved, return-to-count recheck notice. |
| **S10 — Finished request** ([phone](mockups/S10-request-finished-390.png), [desktop](mockups/S10-request-finished-1440.png)) | Read-only quantity cards, reasons, evidence and timeline stack vertically. | Line table on the left and timeline on the right. | Received, Closed, Rejected, Replaced, dropped lines, Short, evidence unavailable. Show PO wherever the request is identified. |
| **S11 — Catalogue items** ([phone](mockups/S11-catalogue-items-390.png), [desktop](mockups/S11-catalogue-items-1440.png)) | Add item, Catalogue tabs, search/category controls and missing-data filters above photo cards. | Photo table with item, category, unit, frequency, PAR, supplier, price and active state. | Loading, empty/filter empty, missing PAR/supplier/price, active/inactive, photo/placeholder, read failure. |
| **S12 — Catalogue suppliers** ([phone](mockups/S12-catalogue-suppliers-390.png), [desktop](mockups/S12-catalogue-suppliers-1440.png)) | Supplier cards show active state, order days and cover. Add supplier remains near the heading. | Supplier table with order days, cover and status. | Active/inactive, no cover, editable cover, add/edit form, invalid or empty order days, duplicate name/code, save failure. |
| **S13 — High TO** ([phone](mockups/S13-catalogue-high-to-390.png), [desktop](mockups/S13-catalogue-high-to-1440.png)) | One global switch card with activation date, followed by search/category/0% filter and item percentage cards. | Global switch card above a table of item, category, saved PAR, percentage and raised PAR. | On, off, 0%, changed percentage, validation, saving/failure. Off preserves each stored percentage and saved PAR. |
| **S14 — Item editor** ([phone](mockups/S14-edit-item-390.png), [desktop](mockups/S14-edit-item-1440.png)) | One form card. Photo and controls first. Name/category are full width; unit/PAR share a row. Remaining fields stack. Cancel/Save above navigation. | Wide form card with paired columns, full-width notes and actions at the end. | Add, edit, no photo, upload/replace/remove, invalid whole number, duplicate active name, inactive item, save/upload failure. |
| **S15 — Count history/detail** ([phone](mockups/S15-count-history-390.png), [desktop](mockups/S15-count-history-1440.png)) | Count list opens a separate detail view. Quantity rows and a two-column area-photo grid follow the date and submitter. | Past-count list on the left; selected detail, quantity table and three-column photo grid on the right. | Loading, empty, regular/correction, all quantities, available photos, partly/all expired photos, image viewer, read failure. |
| **S16 — Accounts** ([phone](mockups/S16-stocktake-accounts-390.png), [desktop](mockups/S16-stocktake-accounts-1440.png)) | Account list above a create form with username, password and two role choices. | Account table on the left and create form on the right. | Empty/list, creating, duplicate username, validation, success/failure. No account-edit or deactivation controls are added. |

### Visual assumptions and PRD precedence

- The S2 desktop PNG shows a single-column All items side panel. Use that arrangement rather than the brief’s two-column wording.
- The S6 desktop PNG shows a full-width list, not a permanent list/detail split. Use the image.
- S3’s phone image uses two photo columns, despite the broad “one column” description in the brief.
- S14’s phone Shelf-equivalent form fields do not determine S2 layout. S2’s Shelf and Storage controls remain vertically stacked as pictured.
- S15’s “first 5 items” is illustrative. History must expose every submitted quantity.
- “Open” beside the selected historical date means the selected detail, not an editable submitted count.
- FR-43 requires item photos on order screens even where order mockups omit them. Add the shared small photo/placeholder beside the item name.
- A No PAR item gets a supporting note, not a fourth review-result type.
- AC-30 uses High TO off. The illustrated S2 High TO example has different expected values and is a separate fixture.
- Supplier/category editing, add-not-due selection, image viewers, loading failures, intermediate widths and confirmation dialogs are not fully drawn. Reuse the established cards, forms and dialogs.
- There are no starting item photos. Use placeholders. Do not invent product images.
- Actual item-photo removal or replacement applies immediately. Request quantity and price snapshots remain historical.
- For absent responsive variants, retain the information and controls from the supplied variant while applying the screen’s documented layout.
- The S7 No supplier mockup shows Drop and Reject, and the S9 saved mockup may imply a cleared quantity. Follow the settled answers in §2 instead.

## 6. Reusable interface components

Put feature components in [public/stocktake](../../../public/stocktake/). Use ordinary HTML, CSS and JavaScript modules.

| Component | Existing base | Stocktake addition |
| --- | --- | --- |
| Role-aware shell | `StayCrew.setRole`, `setUser`, `icon`, `avatar`, `.sidebar`, `.topbar`, `.mobile-nav` | Verified session startup, new roles, Stocktake navigation, Count/Orders icons and Admin area navigation. |
| Page and card layout | `.content`, `.card`, `.card-head`, `.stack`, `.grid-2` | Screen-specific grids and mobile action bars. |
| Buttons and form fields | `button.primary`, `.ghost`, `.danger`, `.block`, input/select focus rules | Large quantity steppers, inline field errors, reason fields and accessible switches. |
| Search and tabs | `.search`, `.filter-row`, `.segmented` | Category, count-state, order-state and missing-data filters. |
| Item identity | `StayCrew.escapeHtml`, `.who-cell`, existing icon helper | Lazy photo, accessible placeholder, name/unit/category and increase labels. |
| Quantity preview | `.kv`, `.stat-bar`, existing color tokens | On hand, incoming, effective PAR, preview quantity and labelled progress. |
| Save status | `.status`, `.status.error`, `.status.ok`, `.note` | Saving/Saved/Not saved, retry action and conflict panel. |
| Status badge | `.pill` styling conventions | Pending, Incoming, Received, Closed, Rejected, Replaced and Short with text. Do not reuse rank meanings. |
| Lists and tables | `.table-wrap`, `.card.flush`, table styles, `.empty` | Desktop tables and mobile cards without horizontal scrolling. |
| Image upload/viewer | Existing file input and `.dropzone` styles | JPEG resizing, upload progress, retry, replace/remove and keyboard-accessible viewer. |
| Dialog/sheet | Existing focus-visible and hidden-state rules | All items sheet, Short confirmation and reason dialogs with focus trap, Escape and focus return. |
| API and refresh helper | Existing same-origin fetch patterns | Typed error interpretation, request cancellation and 30-second visible-page polling. |
| Offline count draft | No existing general helper | Persist entered quantities and their original revision per user/count/item. Never silently rebase a stale draft. |

Keep Stocktake styles scoped. Preserve existing tokens including `--green-800`, `--bg`, `--surface`, `--text`, `--border` and `--radius-lg`. Check contrast for each new status treatment rather than assuming the existing palette guarantees it.

All controls need labels, visible keyboard focus and text-based status. Quantity controls use a numeric keypad, accept explicit zero and preserve blank values. Touch targets are at least 44 px.

## 7. Verification commands

Commands run from the repository root.

| Label | Command | Use |
| --- | --- | --- |
| **V1** | `pnpm typecheck` | Every code task |
| **V2** | `pnpm test:unit` | Every code task; focused tests may run first |
| **V3** | `pnpm check:postgres` | Schema, transactions, access and running-server contracts |
| **V4** | `pnpm eval --mode replay` | Assistant behavior regression |
| **V5** | `pnpm eval:stage3` | PostgreSQL and retrieval evaluation |
| **V6** | `pnpm test:stocktake-ui` | New isolated browser runner created in T31a |
| **V7** | `git diff --check` | Documentation and patch hygiene |

`pnpm test` alone expects a running application. Use V3 for the managed disposable application instead of pointing contracts at a hosted environment.

V6 must create its own local fixture environment. It must not accept a hosted application or Production database as a test target.

## 8. Ordered implementation tasks

Each task is one reviewable work unit. Its acceptance includes the stated proof and its listed PRD IDs. Commands listed as V1–V7 expand to the exact commands above.

### Epic A — Contracts, schema and access

#### T01 — Freeze implementation contracts

**Purpose:** Give independent builders one agreed contract.

**Dependencies:** Owner approval of this plan.

**Files:** Create [contracts.md](contracts.md) and [verification.md](verification.md).

**Build:**

- Record operation inputs, response fields, actor shape, route ownership and error details.
- Include the settled `addable_items`, null `latest_request_id` and read-only No supplier behavior.
- Reserve migration filenames, advisory lock identity and test fixture ownership.
- Record setup versions and baseline results.
- Preserve all PRD requirements.

**PRD:** FR-02, FR-14–FR-16, FR-20, FR-22, FR-26, FR-32, FR-42; NFR-02, NFR-03; AC-01, AC-07–AC-10, AC-13.

**Proof and commands:** The contract covers every design §7 endpoint, and matches every settled answer in §2. Run V1–V5 for the baseline and V7 for documentation.

#### T02a — Retire the old tables and share the PostgreSQL test setup

**Purpose:** Remove the old tables safely and let several database suites run together.

**Dependencies:** T01.

**Files:** Create [20261212090000_stocktake_retire_legacy.sql](../../../supabase/migrations/20261212090000_stocktake_retire_legacy.sql), [global-setup.ts](../../../integration/postgres/global-setup.ts) and [stocktake-legacy.test.ts](../../../integration/postgres/stocktake-legacy.test.ts). Change [migration.test.ts](../../../integration/postgres/migration.test.ts) and [vitest.postgres.config.ts](../../../vitest.postgres.config.ts).

**Build:**

- Drop exactly the nine tables named in §12, child first, using `IF EXISTS` without `CASCADE`.
- Apply migrations and provision test roles once per database test run. Test files must not race or repeat role creation.
- Replace the assertion of exactly 18 tables with an explicit list of expected tables, and keep the check that every table has row-level security.
- Keep the SQLite schema and all old migration files unchanged.

**PRD:** §15.

**Proof and commands:** Test with the old tables present and holding rows, and with them absent. An unexpected dependency must stop the drop and leave everything in place. Unrelated tables survive. Run V1, V2, V3.

#### T02b — Create the Stocktake schema

**Purpose:** Add the new tables, roles and database rules.

**Dependencies:** T02a.

**Files:** Create [20261212090100_stocktake_v2.sql](../../../supabase/migrations/20261212090100_stocktake_v2.sql), [stocktake-fixture.ts](../../../integration/postgres/stocktake-fixture.ts) and [stocktake-schema.test.ts](../../../integration/postgres/stocktake-schema.test.ts). Update the expected-table list from T02a.

**Build:**

- Expand the PostgreSQL user-role constraint and create the ten new tables, constraints, indexes, sequences and grants.
- Give events only SELECT/INSERT runtime privileges.
- Do not insert a `stocktake_settings` row. [test-postgres.ts](../../../scripts/test-postgres.ts) truncates `users` with `CASCADE` before the HTTP run. Because `updated_by` refers to `users`, that also empties the settings table.

**PRD:** FR-01–FR-06, FR-14–FR-16, FR-19, FR-20, FR-28–FR-32, FR-36, FR-43, FR-46; NFR-03, NFR-04; AC-01, AC-02, AC-07, AC-10–AC-13, AC-21, AC-27, AC-32; PRD §15.

**Proof and commands:** Every constraint rejects a bad row. Forbidden database roles cannot read the new tables, and the runtime role cannot edit or delete events. Run V1, V2, V3.

#### T03 — Resolve current sessions and secure WebSocket upgrades

**Purpose:** Make current database identity authoritative.

**Dependencies:** T02.

**Files:** Change [types.ts](../../../src/db/types.ts), [session.ts](../../../src/auth/session.ts), [guards.ts](../../../src/auth/guards.ts), [index.ts](../../../src/auth/index.ts), [build-app.ts](../../../src/build-app.ts), [broadcast.ts](../../../src/realtime/broadcast.ts), and their existing tests. Create [current-session.ts](../../../src/auth/current-session.ts), [current-session.test.ts](../../../src/auth/current-session.test.ts) and [session.test.ts](../../../spec/session.test.ts).

**Build:**

- Accept the four roles in signed-session parsing.
- Handle malformed encoded cookies safely.
- Resolve user existence and current role for authenticated API requests.
- Make multi-role guards consume the resolved identity.
- Add `GET /api/session`.
- Resolve database identity during `/ws` upgrade; allow only Admin/Cleaner.
- Catch asynchronous upgrade failures and destroy rejected sockets.
- Associate registered sockets with user IDs and expose user-disconnect support.

**PRD:** FR-01, FR-02; AC-01.

**Proof and commands:** Deleted users receive 401, stale cookie roles cannot retain permission, new roles cannot open property sockets, and malformed HTTP/upgrade cookies do not crash the server. Update standalone guard fixtures to use the new identity boundary. Run V1, V2, V3.

#### T04 — Preserve existing feature boundaries

**Purpose:** Prevent new roles entering existing property, Assistant or Slack flows.

**Dependencies:** T03.

**Files:** Change [preferred-property routes](../../../src/features/preferred-property/routes.ts), [admin routes](../../../src/features/preferred-property/admin-routes.ts), [Assistant routes](../../../src/assistant/routes.ts), [Assistant client](../../../src/assistant/client.ts), [tool dispatcher](../../../src/assistant/tools/index.ts), [Slack worker](../../../src/slack/worker.ts), and their relevant tests. Extend [realtime contracts](../../../spec/realtime.test.ts) and [Assistant contracts](../../../spec/assistant.test.ts).

**Build:**

- Restrict property/leaderboard reads and Assistant chat/source inspection to Admin/Cleaner.
- Preserve Admin-only Assistant usage.
- Narrow role types before calling `runAssistant`; reject unsupported runtime roles before stubs, model calls or tool dispatch.
- Recheck the linked user and Cleaner role before Slack execution and every outbound reply, including cached retries.
- Close a deleted Cleaner’s sockets after successful account deletion.
- Keep existing Assistant orchestration and tool sets intact.

**PRD:** FR-02, FR-32; AC-01.

**Proof and commands:** New roles cannot read these APIs or invoke tools directly. A removed or changed Slack identity cannot receive a cached protected reply. Existing Admin/Cleaner workflows still pass. Run V1–V5.

#### T05 — Replace browser role guessing and extend navigation

**Purpose:** Prevent wrong-role pages and menus appearing.

**Dependencies:** T03, T04.

**Files:** Create [session.js](../../../public/session.js) and [browser-session.test.ts](../../../src/auth/browser-session.test.ts). Change [shell.js](../../../public/shell.js), [style.css](../../../public/style.css), [index.html](../../../public/index.html), [home.html](../../../public/home.html), [admin.html](../../../public/admin.html), [cleaner.html](../../../public/cleaner.html), [cleaners.html](../../../public/cleaners.html), [properties.html](../../../public/properties.html) and [reviews.html](../../../public/reviews.html).

**Build:**

- Replace 404-based Admin inference with `/api/session`.
- Hide protected content and navigation until verification completes.
- Add role destinations, Stocktake navigation and correct role labels.
- Preserve Admin access to existing administration.
- Avoid loading property polling on Stocktake pages.
- Supply accessible phone sign-out/navigation behavior.

**PRD:** FR-02; NFR-01, NFR-05, NFR-06; AC-01, AC-16.

**Proof and commands:** Simulate slow session responses and denied direct navigation. No Admin controls flash for another role. Existing pages still initialize correctly. Run V1, V2; include these cases in V6 when available.

### Epic B — Stocktake operations and storage

#### T06 — Establish operation contracts, transactions, events and route composition

**Purpose:** Give every feature mutation the same boundaries.

**Dependencies:** T01–T03.

**Files:** Create [types.ts](../../../src/features/stocktake/types.ts), [errors.ts](../../../src/features/stocktake/errors.ts), [transaction.ts](../../../src/features/stocktake/transaction.ts), [events.ts](../../../src/features/stocktake/events.ts), [routes.ts](../../../src/features/stocktake/routes.ts), and route files named `catalogue-routes.ts`, `account-routes.ts`, `count-routes.ts`, `request-routes.ts`, `image-routes.ts`, `purge-routes.ts` in the same directory. Create colocated tests. Change [audit.ts](../../../src/audit.ts) and [build-app.ts](../../../src/build-app.ts).

**Build:**

- Define Zod schemas, JSON types, quantity bounds and structured errors.
- Provide the single advisory-lock transaction helper.
- Record permanent events with old/new values and reasons.
- Support a system audit actor for purge work.
- Register route modules and injected image storage.
- Establish permission-before-availability handling and route-local image body limits.

**PRD:** FR-02, FR-32; NFR-03, NFR-04; AC-01, AC-10.

**Proof and commands:** Direct operations reject wrong actors. Failed transactions leave no business events. Successful mutations produce one permanent event; retries do not duplicate it. SQLite boundaries return the intended 401/403/503 responses. Run V1, V2, V3.

#### T07 — Implement scheduling and exact calculations

**Purpose:** Make due dates and shortages deterministic.

**Dependencies:** T01, T06.

**Files:** Create [schedule.ts](../../../src/features/stocktake/schedule.ts), [calculation.ts](../../../src/features/stocktake/calculation.ts), [schedule.test.ts](../../../src/features/stocktake/schedule.test.ts) and [calculation.test.ts](../../../src/features/stocktake/calculation.test.ts).

**Build:**

- Sydney dates, frequency schedules, overdue items, supplier order days and next order date.
- Global High TO with per-item percentages.
- Supplier cover day and additive percentages.
- Exact ceiling and nonnegative shortages.
- Null PAR and blank quantity handling.
- Follow-up eligibility without clearing later-dated follow-ups.

**PRD:** FR-08–FR-13, FR-19, FR-21, FR-33–FR-35, FR-37–FR-41, FR-44; AC-05, AC-06, AC-17, AC-23–AC-25, AC-30, AC-13.

**Proof and commands:** Test every PRD §7 example, 0% items, first-Monday boundaries, Sydney date rollover, late counts, null PAR and maximum valid values. Test 25/62/88/232 after suitable prior history and 232 on the first count. Run V1, V2.

#### T08 — Implement Catalogue management and High TO

**Purpose:** Let Admin maintain the rules used by future counts.

**Dependencies:** T06, T07.

**Files:** Create [catalogue.ts](../../../src/features/stocktake/catalogue.ts) and [stocktake-catalogue.test.ts](../../../integration/postgres/stocktake-catalogue.test.ts). Fill [catalogue-routes.ts](../../../src/features/stocktake/catalogue-routes.ts).

**Build:**

- Item, supplier and category creation/editing.
- Optional PAR, supplier and price; missing-data totals.
- Active/inactive state, frequency, order days and cover settings.
- One High TO switch and activation timestamp; per-item percentages. A missing settings row means High TO is off. Save the setting with an upsert.
- Remove deactivated items from open counts as specified by the design.
- Preserve historical requests and snapshots.
- Mark pending items for follow-up when effective supplier changes, including supplier reactivation.
- Validate nonempty order days and duplicate names/codes.

**PRD:** FR-03–FR-05, FR-07–FR-11, FR-22, FR-34, FR-38, FR-40, FR-41, FR-33; NFR-04; AC-03, AC-04, AC-06, AC-13, AC-17, AC-25.

**Proof and commands:** Catalogue edits affect the next submission but never rewrite existing request calculations. Inactive history remains readable. Supplier changes schedule a recount rather than immediately moving pending lines. With no settings row, High TO reads as off and can still be switched on. Run V1, V2, V3.

#### T09 — Implement Stocktake account operations

**Purpose:** Create the two new account types without Cleaner records.

**Dependencies:** T06.

**Files:** Create [accounts.ts](../../../src/features/stocktake/accounts.ts) and [stocktake-accounts.test.ts](../../../integration/postgres/stocktake-accounts.test.ts). Fill [account-routes.ts](../../../src/features/stocktake/account-routes.ts).

**Build:**

- Admin-only list/create operations for Storekeeper and Purchasing.
- Reuse existing password hashing.
- Validate role and input; return duplicate username errors.
- Exclude hashes and passwords from responses, events and logs.

**PRD:** FR-01, FR-02; NFR-04; AC-01.

**Proof and commands:** Both roles can sign in. Neither gets a Cleaner row. Other roles cannot create accounts or request another role. Run V1, V2, V3.

#### T10 — Implement the private Catalogue importer

**Purpose:** Load the approved starting Catalogue repeatably.

**Dependencies:** T02, T08.

**Files:** Create [import-stocktake.ts](../../../scripts/import-stocktake.ts), [import-stocktake.test.ts](../../../scripts/import-stocktake.test.ts) and [stocktake-import.test.ts](../../../integration/postgres/stocktake-import.test.ts).

**Build:**

- Accept explicit item and supplier file paths.
- Read the connection only from `IMPORT_DATABASE_URL`, like [import-sqlite-postgres.ts](../../../scripts/import-sqlite-postgres.ts).
- Add `--dry-run`, which validates everything and reports totals without writing.
- Validate all rows before committing one transaction.
- Match by item import key and supplier code; insert missing records only.
- Preserve Admin edits on repeat runs.
- Apply approved frequencies, High TO defaults and supplier schedule defaults.
- Ignore `order_pack_size`.
- Report aggregate totals and validation locations without printing private values.

**PRD:** FR-06–FR-09, FR-33, FR-37, FR-40; AC-02, AC-06, AC-17, AC-24.

**Proof and commands:** Synthetic fixtures test rollback, duplicate identifiers, repeat import preserving edits, and a dry run that writes nothing. Private release validation must confirm 232 items, 30 suppliers, 22 missing suppliers, 12 missing PAR values and 86 missing prices. Run V1, V2, V3. The later authorized import command is `node scripts/import-stocktake.ts --items <private-items-path> --suppliers <private-suppliers-path>`. Run it with `--dry-run` first.

#### T11 — Implement count creation, drafts, confirmation and discard

**Purpose:** Persist one shared count without treating prefills as observations.

**Dependencies:** T06–T08.

**Files:** Create [counts.ts](../../../src/features/stocktake/counts.ts) and [stocktake-counts.test.ts](../../../integration/postgres/stocktake-counts.test.ts). Fill the draft endpoints in [count-routes.ts](../../../src/features/stocktake/count-routes.ts).

**Build:**

- Today summary, start/resume, count detail and add-not-due operations.
- Fixed regular due list; empty corrections.
- Last-count shelf/storage prefills, with subsequent receipts added to storage.
- Explicit confirmation and null-aware saves.
- Sequence revisions and stale-save rejection.
- Server preview on reads and saves.
- Eligible discard behavior and rejection of later writes to discarded counts.

**PRD:** FR-12–FR-17, FR-40–FR-42, FR-44, FR-05, FR-32, FR-35, FR-36; NFR-02, NFR-03; AC-07, AC-08, AC-16, AC-22, AC-24, AC-27, AC-28, AC-30, AC-04.

**Proof and commands:** Concurrent starts return one open count. Prefills remain unconfirmed. Explicit zeros count; blanks do not. Removed/re-added lines never reuse revisions. Corrections affect only added items. Run V1, V2, V3.

#### T12 — Implement image validation and private storage transport

**Purpose:** Store valid images without exposing storage access to the browser.

**Dependencies:** T06.

**Files:** Create [storage.ts](../../../src/features/stocktake/storage.ts), [images.ts](../../../src/features/stocktake/images.ts), [storage.test.ts](../../../src/features/stocktake/storage.test.ts) and [images.test.ts](../../../src/features/stocktake/images.test.ts).

**Build:**

- Small storage interface with hosted and in-memory implementations.
- Random object names and metadata-before-upload lifecycle.
- Four-megabyte limit and complete JPEG validation through the final marker.
- Safe transport failures without logging credentials or object contents.
- Injectable storage for tests.
- Explicit missing-storage errors.

**PRD:** FR-02, FR-30, FR-36, FR-43; AC-01, AC-20, AC-21, AC-29.

**Proof and commands:** Reject truncated JPEGs, false content types and oversized bodies. Simulate interrupted uploads and verify a discoverable metadata record remains for cleanup. Run V1, V2.

#### T13 — Implement photo attachment, replacement and authorized reads

**Purpose:** Make photos usable evidence with immediate access revocation.

**Dependencies:** T08, T11, T12.

**Files:** Change [images.ts](../../../src/features/stocktake/images.ts), [counts.ts](../../../src/features/stocktake/counts.ts), [catalogue-routes.ts](../../../src/features/stocktake/catalogue-routes.ts) and [count-routes.ts](../../../src/features/stocktake/count-routes.ts). Fill [image-routes.ts](../../../src/features/stocktake/image-routes.ts). Create [stocktake-images.test.ts](../../../integration/postgres/stocktake-images.test.ts).

**Build:**

- Count-area upload/removal and Admin item-photo upload/replacement/removal.
- Recheck ownership and state while attaching under the shared lock.
- Define one usable-photo predicate for display and submission.
- Revoke the previous item-photo URL in the replacement transaction.
- Authenticate every image request, including ETag revalidation.
- Use `private, no-store` for count/evidence images and `private, no-cache` for item photos.
- Enforce 90-day count-photo expiry at read time.

**PRD:** FR-02, FR-18, FR-36, FR-43; NFR-04; AC-01, AC-21, AC-27, AC-29.

**Proof and commands:** Unattached/deleted/expired images cannot be viewed or satisfy readiness. Old item URLs fail immediately after replacement. A cached item image cannot receive 304 after access is lost. Run V1, V2, V3.

#### T14 — Implement hourly image cleanup and scheduler authentication

**Purpose:** Delete expired and abandoned objects without relying on user activity.

**Dependencies:** T12, T13.

**Files:** Create [purge.ts](../../../src/features/stocktake/purge.ts), [purge-auth.ts](../../../src/features/stocktake/purge-auth.ts), their colocated tests, [stocktake-purge.test.ts](../../../integration/postgres/stocktake-purge.test.ts), [enable-stocktake-purge.sql](../../../scripts/enable-stocktake-purge.sql) and [disable-stocktake-purge.sql](../../../scripts/disable-stocktake-purge.sql). Fill [purge-routes.ts](../../../src/features/stocktake/purge-routes.ts).

**Build:**

- Signed `POST /api/internal/stocktake/purge`, following the existing recovery pattern with a distinct Stocktake signature scope.
- Hourly schedule, at most 100 objects per run.
- Expired count photos, unattached images older than 24 hours and explicitly removed images.
- Mark deleted under lock, delete object, then mark purged.
- Retry failed deletions; treat an already missing object as success.
- Keep attached order evidence and current item photos.
- Write one system audit summary per run.

**PRD:** FR-02, FR-36, FR-43; NFR-04; AC-01, AC-27, AC-29.

**Proof and commands:** Test expiry boundaries, failed deletes, repeated runs, attachment/purge races and forged/expired/cross-purpose signatures. Run V1, V2, V3. Scheduler execution in Preview belongs to the separately approved release steps.

#### T15 — Implement pending-request rebuilding and PO allocation

**Purpose:** Replace only the pending quantities affected by a count.

**Dependencies:** T07, T08, T11.

**Files:** Create [requests.ts](../../../src/features/stocktake/requests.ts) and [stocktake-replacement.test.ts](../../../integration/postgres/stocktake-replacement.test.ts).

**Build:**

- Internal request-builder operation called inside submission’s transaction.
- Supplier-order-day eligibility and No supplier holding behavior.
- Cross-supplier removal of eligible counted items’ old pending lines.
- Carry untouched lines with their source count and calculation snapshots.
- Preserve off-day and later-follow-up lines.
- Do not create empty requests or replace unchanged requests.
- Allocate new PO numbers and preserve replaced requests’ numbers.
- Return a null successor when the supplier has no pending request.

**PRD:** FR-19–FR-23, FR-26, FR-37, FR-39, FR-41, FR-46, FR-32; NFR-03; AC-09, AC-10, AC-13, AC-23, AC-25, AC-26, AC-32.

**Proof and commands:** Test Bath Towel replacement, Oven Cleaner carry-forward, supplier reassignment, inactive/reactivated suppliers, holding-list transfer, off-day preservation and removal to zero. Assert no item appears on two current pending requests. Run V1, V2, V3.

#### T16 — Implement count submission and exact replay

**Purpose:** Commit a complete count and its requests atomically.

**Dependencies:** T11, T13, T15.

**Files:** Change [counts.ts](../../../src/features/stocktake/counts.ts) and [count-routes.ts](../../../src/features/stocktake/count-routes.ts). Create [stocktake-submit.test.ts](../../../integration/postgres/stocktake-submit.test.ts).

**Build:**

- Readiness checks with named missing items and areas.
- Current PAR/High TO/cover/incoming snapshots.
- Follow-up clearing/retention rules, including late counts.
- Request rebuilding in the same transaction.
- Persist the full submission response.
- Replay the saved response without recalculation after later edits.

**PRD:** FR-10–FR-13, FR-16, FR-19–FR-23, FR-32, FR-35–FR-39, FR-41, FR-45, FR-46, FR-33; NFR-03, NFR-04; AC-03, AC-05, AC-08–AC-10, AC-13, AC-17, AC-21, AC-23, AC-26, AC-27, AC-31, AC-32.

**Proof and commands:** Missing or unusable photos block regular submission. Corrections need no new photos. A lost response followed by retry returns identical JSON and creates no additional events or requests. Run V1, V2, V3.

#### T17 — Implement approval, dropping and rejection

**Purpose:** Make only the current supplier request incoming.

**Dependencies:** T15, T16.

**Files:** Change [requests.ts](../../../src/features/stocktake/requests.ts). Fill decision endpoints in [request-routes.ts](../../../src/features/stocktake/request-routes.ts). Create [stocktake-decisions.test.ts](../../../integration/postgres/stocktake-decisions.test.ts).

**Build:**

- Purchasing-only approval with optional dropped lines and reasons.
- Reject with a required reason.
- Require at least one retained line on approval.
- Reject stale/replaced decisions, with a null successor when there is none.
- Refuse approval, dropping and rejection of the No supplier list.
- Preserve dropped/rejected history and set follow-ups.
- Include linen in the same approval path.

**PRD:** FR-22, FR-24–FR-27, FR-31, FR-41, FR-32; NFR-03, NFR-04; AC-10, AC-13–AC-15, AC-19.

**Proof and commands:** Race approval against submission and against another approval. Only one version becomes incoming. Dropping all lines cannot approve an empty order. Run V1, V2, V3.

#### T18 — Implement confirmed reductions and evidence attachment

**Purpose:** Remove quantities that the supplier will not deliver.

**Dependencies:** T12, T13, T17.

**Files:** Change [requests.ts](../../../src/features/stocktake/requests.ts), [images.ts](../../../src/features/stocktake/images.ts) and [request-routes.ts](../../../src/features/stocktake/request-routes.ts). Create [stocktake-adjustments.test.ts](../../../integration/postgres/stocktake-adjustments.test.ts).

**Build:**

- Evidence upload scoped to a request line and uploader.
- Lower expected quantity only; require reason.
- Equal-value retries change nothing.
- Zero finishes the line and can close an entirely undelivered request.
- Attach evidence in the adjustment transaction.
- Reject wrong-line, wrong-person, expired, deleted or reused evidence.
- Set follow-up and expose reason/evidence to all three roles.

**PRD:** FR-30–FR-32, FR-41; NFR-03, NFR-04; AC-18, AC-20, AC-25.

**Proof and commands:** Approved 10 reduced to 8 yields incoming 8 and the next PRD example orders 2. An increase is refused. Failed adjustments leave evidence hidden. Finished/dropped lines cannot be adjusted. Run V1, V2, V3.

#### T19 — Implement receipts and open-count reconciliation

**Purpose:** Record arrivals once and remove Short quantities from incoming.

**Dependencies:** T11, T18.

**Files:** Change [requests.ts](../../../src/features/stocktake/requests.ts), [counts.ts](../../../src/features/stocktake/counts.ts) and [request-routes.ts](../../../src/features/stocktake/request-routes.ts). Create [stocktake-receipts.test.ts](../../../integration/postgres/stocktake-receipts.test.ts).

**Build:**

- Receive selected unfinished lines from an Incoming request.
- Validate all submitted lines before saving any.
- Leave blank lines incoming.
- Compute Short from current expected quantity; accept overdelivery.
- Finish lines once and derive Received/Closed request state.
- Update current-stock calculations and follow-ups.
- Add the received quantity to a nonblank Storage value in the open count, remove confirmation and always issue a new revision.
- Return clear persisted state after duplicate/stale attempts.

**PRD:** FR-15, FR-17, FR-27–FR-31, FR-41, FR-32; NFR-03, NFR-04; AC-11, AC-12, AC-15, AC-18, AC-22, AC-25, AC-28.

**Proof and commands:** Test separate Shampoo/Conditioner receipts, both Short examples, zero receipt, overdelivery, duplicate receipts, mixed valid/finished line rollback and an offline stale save after delivery. Run V1, V2, V3.

#### T20 — Implement request and history read models

**Purpose:** Return enough information for all read-only screens without leaking secrets.

**Dependencies:** T16–T19.

**Files:** Create [queries.ts](../../../src/features/stocktake/queries.ts) and [stocktake-queries.test.ts](../../../integration/postgres/stocktake-queries.test.ts). Complete read endpoints in [count-routes.ts](../../../src/features/stocktake/count-routes.ts) and [request-routes.ts](../../../src/features/stocktake/request-routes.ts).

**Build:**

- Request list/filter/detail with PO, status, dates, snapshots, reasons and attached evidence.
- Count history/detail with submitter, all quantities and area-photo state.
- Explain missing/expired images without losing count history.
- Include item photo references on order lines.
- Keep historical numbers independent of current Catalogue edits.

**PRD:** FR-05, FR-11, FR-18, FR-23, FR-31, FR-35, FR-36, FR-43, FR-46, FR-29, FR-32; AC-04, AC-14, AC-19–AC-21, AC-27, AC-29, AC-32.

**Proof and commands:** All three Stocktake roles see the required history; Cleaner and signed-out callers do not. No storage credentials, password hashes or unattached evidence appear. Run V1, V2, V3.

### Epic C — Responsive web interface

#### T21 — Build shared Stocktake browser components

**Purpose:** Keep screens consistent and avoid duplicated transport behavior.

**Dependencies:** T01, T05, T06.

**Files:** Create [api.js](../../../public/stocktake/api.js), [components.js](../../../public/stocktake/components.js), [images.js](../../../public/stocktake/images.js), [common.css](../../../public/stocktake/common.css) and [browser-components.test.ts](../../../src/features/stocktake/browser-components.test.ts).

**Build:**

- Components listed in §6.
- Structured error handling and pending-action feedback.
- Visible-page refresh every 30 seconds and on focus.
- Image conversion/resizing to JPEG: 1,600 px for count/evidence, 640 px for item photos.
- Accessible dialog, photo viewer and action-bar primitives.
- Text-only rendering or escaped interpolation for record values.

**PRD:** FR-11, FR-23, FR-30, FR-35, FR-36, FR-43, FR-46; NFR-01, NFR-02, NFR-05, NFR-06; AC-16, AC-20, AC-21, AC-29, AC-32.

**Proof and commands:** Test refresh pause/resume, accessible labels, error preservation, image dimensions and hostile text values. Run V1, V2.

#### T22a — Build the S1 and S2 layout and navigation

**Purpose:** Support the full phone counting workflow.

**Dependencies:** T11, T13, T21.

**Files:** Create [stocktake-count.html](../../../public/stocktake-count.html), [count.js](../../../public/stocktake/count.js), [count.css](../../../public/stocktake/count.css) and [browser-count.test.ts](../../../src/features/stocktake/browser-count.test.ts).

**Build:**

- S1 summary/start/resume and nonblocking incoming reminder.
- One-item counting, category navigation, All items sheet/panel and add-not-due flow.
- Shelf/Storage inputs and steppers, confirmation and navigation.
- Server previews and counted progress.

**PRD:** FR-11–FR-13, FR-15–FR-17, FR-35, FR-40–FR-44; NFR-01, NFR-05, NFR-06; AC-08, AC-16, AC-22, AC-24, AC-28–AC-30.

**Proof and commands:** Prefills show as unconfirmed, explicit zeros count, the reminder does not block, and an item that is not due can be added. Run V1, V2; verify S1/S2 through V6.

#### T22b — Add saved drafts, retry and conflicts

**Purpose:** Keep entries safe when the connection or another person gets in the way.

**Dependencies:** T22a.

**Files:** Create [drafts.js](../../../public/stocktake/drafts.js) and [browser-drafts.test.ts](../../../src/features/stocktake/browser-drafts.test.ts). Change [count.js](../../../public/stocktake/count.js).

**Build:**

- Persist unsaved drafts with their original revision across reloads.
- Saving/Saved/Not saved states, automatic/manual retry and explicit conflict reconciliation.
- Prevent submission while local changes are unsaved.

**PRD:** FR-14, FR-15; NFR-02; AC-07, AC-28.

**Proof and commands:** Simulate failed saves, reload, conflict after delivery and a second Storekeeper. Local entries remain available and are never sent with a newer revision silently. Run V1, V2; verify S2 through V6.

#### T23 — Build S3–S5 photos, review and result

**Purpose:** Make completeness and submission consequences clear.

**Dependencies:** T13, T16, T21, T22.

**Files:** Create [count-photos.js](../../../public/stocktake/count-photos.js), [count-review.js](../../../public/stocktake/count-review.js), [count-result.js](../../../public/stocktake/count-result.js), [count-flow.css](../../../public/stocktake/count-flow.css) and [browser-count-flow.test.ts](../../../src/features/stocktake/browser-count-flow.test.ts). Change [count.js](../../../public/stocktake/count.js).

**Build:**

- Nine-area upload grid with retry and replacement.
- Readiness summaries and named links to missing items/photos.
- Every review quantity, exactly three result labels and row editing.
- Correction/discard presentation.
- Supplier-grouped result with PO numbers and next-order-day shortages.
- Recover submission results after a lost response.

**PRD:** FR-16, FR-19, FR-21–FR-23, FR-35–FR-39, FR-45, FR-46, FR-11; NFR-01–NFR-03, NFR-05, NFR-06; AC-08–AC-10, AC-13, AC-16, AC-21, AC-23, AC-27, AC-31, AC-32.

**Proof and commands:** Missing areas are named, expired photos do not count, corrections skip new photos, row edits return to review correctly and retry does not duplicate submission. Run V1, V2; verify S3–S5 through V6.

#### T24 — Build S6 and S10 order browsing

**Purpose:** Give all three roles a clear current and historical order view.

**Dependencies:** T20, T21.

**Files:** Create [stocktake-orders.html](../../../public/stocktake-orders.html), [orders.js](../../../public/stocktake/orders.js), [request-view.js](../../../public/stocktake/request-view.js), [orders.css](../../../public/stocktake/orders.css) and [browser-orders.test.ts](../../../src/features/stocktake/browser-orders.test.ts).

**Build:**

- Role-specific default filters, search and request navigation.
- Mobile cards and desktop tables.
- Read-only quantities, dropped lines, reasons, evidence and timeline.
- PO numbers and explicit No supplier treatment.
- Visible-page refresh without overwriting an active input form.

**PRD:** FR-11, FR-18, FR-23, FR-31, FR-35, FR-43, FR-46, FR-29; NFR-01, NFR-05, NFR-06; AC-14, AC-19, AC-20, AC-29, AC-32.

**Proof and commands:** Test each request status, empty results and refresh failure. Historical snapshots remain visible after Catalogue edits. Run V1, V2; verify S6/S10 through V6.

#### T25 — Build S7 and S8 Purchasing actions

**Purpose:** Support deliberate decisions and supplier reductions.

**Dependencies:** T17, T18, T21, T24.

**Files:** Create [purchasing.js](../../../public/stocktake/purchasing.js), [purchasing.css](../../../public/stocktake/purchasing.css) and [browser-purchasing.test.ts](../../../src/features/stocktake/browser-purchasing.test.ts). Change [orders.js](../../../public/stocktake/orders.js).

**Build:**

- Approve, per-line drop and rejection forms with required reasons.
- Read-only No supplier view that explains the Admin must assign a supplier.
- Replaced/already-decided handling, latest-request navigation, and a return to Orders when there is no newer request.
- Approval success with manual supplier-placement reminder.
- Reduction form, optional evidence and zero closure.
- Preserve form inputs on recoverable failures.
- Disable unavailable actions in both normal and stale states.

**PRD:** FR-22–FR-27, FR-30, FR-31, FR-35, FR-46, FR-11; NFR-02, NFR-03, NFR-05, NFR-06, NFR-01; AC-10, AC-13–AC-15, AC-18–AC-20, AC-32.

**Proof and commands:** Dropping needs a reason, all-drop approval is prevented, replaced requests cannot be approved, increases are refused and expired evidence asks for re-upload. Run V1, V2; verify S7/S8 through V6.

#### T26 — Build S9 delivery entry

**Purpose:** Make receipts clear while preserving untouched incoming lines.

**Dependencies:** T19, T21, T24.

**Files:** Create [receiving.js](../../../public/stocktake/receiving.js), [receiving.css](../../../public/stocktake/receiving.css) and [browser-receiving.test.ts](../../../src/features/stocktake/browser-receiving.test.ts). Change [orders.js](../../../public/stocktake/orders.js).

**Build:**

- Expected and received quantities per eligible line.
- Blank-versus-zero behavior.
- Short preview and confirmation before saving.
- Stale/duplicate receipt reconciliation.
- Success summary and return-to-count recheck message.

**PRD:** FR-17, FR-28–FR-31; NFR-01–NFR-03, NFR-05, NFR-06; AC-11, AC-12, AC-15, AC-18, AC-22.

**Proof and commands:** Test separate deliveries, Short confirmation/back, untouched lines, overdelivery and lost responses. Run V1, V2; verify S9 through V6.

#### T27 — Build S11 and S12 Catalogue browsing and supplier editing

**Purpose:** Make missing data and supplier schedules maintainable.

**Dependencies:** T08, T21.

**Files:** Create [stocktake-catalogue.html](../../../public/stocktake-catalogue.html), [catalogue.js](../../../public/stocktake/catalogue.js), [suppliers.js](../../../public/stocktake/suppliers.js), [catalogue.css](../../../public/stocktake/catalogue.css) and [browser-catalogue.test.ts](../../../src/features/stocktake/browser-catalogue.test.ts).

**Build:**

- Item cards/table, photos, category search and missing-data filters.
- Supplier list and add/edit form with contact fields, website, order days, cover and active state.
- Category add/rename controls.
- Clear save failures and inactive-state treatment.

**PRD:** FR-03–FR-07, FR-34, FR-38, FR-40, FR-43; NFR-01, NFR-05, NFR-06; AC-02–AC-04, AC-17, AC-29.

**Proof and commands:** Filters match returned totals, no order-day selection is refused and long names fit at 390 px. Run V1, V2; verify S11/S12 through V6.

#### T28 — Build S13 and S14 High TO and item editing

**Purpose:** Expose all approved item fields and global High TO behavior.

**Dependencies:** T08, T13, T21, T27.

**Files:** Create [high-to.js](../../../public/stocktake/high-to.js), [item-editor.js](../../../public/stocktake/item-editor.js), [item-editor.css](../../../public/stocktake/item-editor.css) and [browser-item-editor.test.ts](../../../src/features/stocktake/browser-item-editor.test.ts). Change [catalogue.js](../../../public/stocktake/catalogue.js).

**Build:**

- Global switch with activation date.
- Searchable per-item percentages and 0% filter.
- Complete item editor, nullable fields and frequency/active controls.
- Photo upload, replacement, removal and placeholder.
- Field-level whole-number/range errors.
- Keep saved PAR distinct from the raised preview.

**PRD:** FR-03, FR-05, FR-08–FR-11, FR-40, FR-43; NFR-01, NFR-05, NFR-06; AC-03, AC-04, AC-06, AC-29.

**Proof and commands:** High TO off preserves PAR and configured percentages. Invalid values do not save. Removing a photo restores placeholders. Run V1, V2; verify S13/S14 through V6.

#### T29 — Build S15 and S16 history and accounts

**Purpose:** Finish read-only count evidence and Admin account creation.

**Dependencies:** T09, T20, T21.

**Files:** Create [stocktake-history.html](../../../public/stocktake-history.html), [history.js](../../../public/stocktake/history.js), [history.css](../../../public/stocktake/history.css), [stocktake-accounts.html](../../../public/stocktake-accounts.html), [accounts.js](../../../public/stocktake/accounts.js), [accounts.css](../../../public/stocktake/accounts.css) and [browser-history-accounts.test.ts](../../../src/features/stocktake/browser-history-accounts.test.ts).

**Build:**

- Count list/detail with all quantities and area images.
- Expired-photo placeholders without losing count details.
- Account list and create form for the two allowed roles.
- Duplicate username feedback and safe success handling.

**PRD:** FR-01, FR-02, FR-18, FR-36; NFR-01, NFR-05, NFR-06; AC-01, AC-21, AC-27.

**Proof and commands:** All Stocktake roles can inspect count evidence; only Admin can create accounts. History is not limited to five items. Run V1, V2; verify S15/S16 through V6.

### Epic D — Cross-feature verification and release preparation

#### T30a — Complete the route, access and regression contracts

**Purpose:** Prove who can do what, and that existing features still work.

**Dependencies:** T02–T20.

**Files:** Create [stocktake.test.ts](../../../spec/stocktake.test.ts), [stocktake-access.test.ts](../../../spec/stocktake-access.test.ts) and [stocktake-contracts.test.ts](../../../src/features/stocktake/stocktake-contracts.test.ts). Change [test-postgres.ts](../../../scripts/test-postgres.ts) only for deterministic fixture/reset support and update [spec README](../../../spec/README.md).

**Build:**

- Exercise every route as signed out and as all four roles.
- Compare direct-operation results with HTTP results.
- Keep functional new-role tests on PostgreSQL.
- Preserve existing feature, Assistant, Slack and WebSocket contracts.

**PRD:** FR-01–FR-46; AC-01–AC-15, AC-17–AC-32.

**Proof and commands:** Run V1–V5. Use both Assistant orchestration modes as the current CI does.

#### T30b — Prove concurrency, retries and permanent records

**Purpose:** Prove that simultaneous and repeated actions never duplicate an order.

**Dependencies:** T02–T20.

**Files:** Create [stocktake-concurrency.test.ts](../../../integration/postgres/stocktake-concurrency.test.ts).

**Build:**

- Race submit/approve, approve/approve, start/receive, receive/save, adjustment/receipt and attachment/purge.
- Verify all-line receipt validation is atomic.
- Verify event counts, recorded actors and stored-response replay.

**PRD:** FR-14–FR-16, FR-19, FR-20, FR-25, FR-26, FR-28–FR-30, FR-36; NFR-02–NFR-04; AC-07, AC-10–AC-12, AC-18, AC-27, AC-28.

**Proof and commands:** Run V1, V2, V3. Every review-risk row in §10 must have a test or an explicit documented boundary.

#### T31a — Add the local browser runner

**Purpose:** Provide a safe local app for browser tests and visual comparison.

**Dependencies:** T05, T21–T30.

**Files:** Change [package.json](../../../package.json), [pnpm-lock.yaml](../../../pnpm-lock.yaml), [.gitignore](../../../.gitignore) and [preview-checks.yml](../../../.github/workflows/preview-checks.yml). Create [test-stocktake-ui.ts](../../../scripts/test-stocktake-ui.ts), [playwright.stocktake.config.ts](../../../playwright.stocktake.config.ts) and a first smoke test in [stocktake.spec.ts](../../../spec/browser/stocktake.spec.ts).

**Build:**

- Add a pinned Playwright development dependency and the V6 command. This is the plan's only new package. The existing jsdom tests cannot measure layout, scrolling or real focus. It is not installed in Production.
- Start disposable PostgreSQL and a local application with injected fake image storage.
- Use synthetic fixtures for 232 items and stub external integrations.
- Add `pnpm test:stocktake-ui --serve`. It keeps the synthetic app running and prints one login for each role. The owner can use it to look at live pages by hand.
- Keep generated screenshots/reports ignored.
- Add a CI browser job with the required browser installation.

**PRD:** NFR-01, NFR-05; AC-16.

**Proof and commands:** The smoke test signs in as each role. The runner refuses a hosted address. Serve mode stops cleanly and removes its database. Run V1, V2, V6, V7.

#### T31b — Test the full flows at both widths

**Purpose:** Prove real browser behavior and the measurable layout requirements at both widths.

**Dependencies:** T31a.

**Files:** Extend [stocktake.spec.ts](../../../spec/browser/stocktake.spec.ts). Update [verification.md](verification.md).

**Build:**

- Open every S1–S16 screen at 390 × 844 and 1440 × 900 and assert that it renders its main content, has no sideways scrolling and has no console errors.
- Cover supplied variants and undrawn failure states.
- Screenshots are saved for the owner to look at. They are not compared with the PNGs, and none is committed.

**PRD:** FR-01–FR-46; NFR-01–NFR-06; AC-01–AC-32.

**Proof and commands:** Run V1, V2, V6 and V7. Complete a 232-item count at 390 px without horizontal scrolling. Check keyboard order, focus restoration, 200% zoom, sticky controls, save retry, image expiry and role navigation. Visual fidelity to the mockups is not checked, by the owner's decision.

#### T32 — Prepare operational documentation and release evidence

**Purpose:** Make deployment reviewable before requesting external actions.

**Dependencies:** T30, T31 and owner answers required for launch.

**Files:** Create [0012-stocktake-access.md](../../decisions/0012-stocktake-access.md) and [release.md](release.md). Update [0002-access-control.md](../../decisions/0002-access-control.md), [PostgreSQL guide](../../guides/postgresql.md), [engineering index](../../README.md), [feature index](../README.md), [repository README](../../../README.md) and [verification.md](verification.md).

**Build:**

- Supersede only the obsolete access decisions.
- Document PostgreSQL-only Stocktake, private import, storage setup and hourly purge.
- Record test results, visual comparisons and unresolved issues.
- Prepare the exact Preview and Production release checklist.
- Record the old-table drop list, that the drop is permanent, and app rollback limits.
- Include four-week checks for duplicate ordering and count duration.

**PRD:** FR-01, FR-02, FR-06, FR-32, FR-36; NFR-03, NFR-04; AC-01, AC-02, AC-16, AC-27; PRD §§11, 15, 16.

**Proof and commands:** Run V7 and review every documented command against the implemented tooling. Attach final V1–V6 results. No private records, credentials, supplier prices or deployment identifiers enter committed documentation.

## 9. Worktrees and shared-file coordination

Do not run tasks concurrently merely because their numbers differ. Use their dependencies and this ownership table.

| Workstream | Tasks | Parallel work allowed |
| --- | --- | --- |
| Contracts/schema | T01 → T02a → T02b | Foundation work first. No other migration writer. |
| Shared access | T03 → T04 → T05 | After T03, feature backend work may proceed separately. |
| Feature foundation | T06 → T07 | T05 may run alongside T07 after shared `build-app.ts` changes land. |
| Catalogue/accounts/import | T08, T09, T10 | T09 may run beside T08. T10 follows T08. |
| Count operations | T11 → T13 → T16 | Serial ownership of `counts.ts` and `count-routes.ts`. |
| Image transport | T12 → T13 → T14 | T12 may run beside T08/T11. T14 may run beside request work. |
| Request operations | T15 → T17 → T18 → T19 → T20 | T16 joins after T15. Do not edit `requests.ts` concurrently. |
| Shared browser code | T21 | May run beside backend work after contracts and shell are stable. |
| Count UI | T22a → T22b → T23 | May run beside order and Catalogue UI. |
| Order UI | T24 → T25 → T26 | Serialize integration edits to `orders.js`; separate modules remain task-owned. |
| Catalogue UI | T27 → T28 | May run beside count/order UI. |
| History/accounts UI | T29 | May run beside other UI work after its API dependencies. |
| Final verification | T30a, T30b → T31a → T31b → T32 | T30a and T30b may run side by side. Fixes return to the owning task/workstream. |

Exclusive ownership rules:

| Shared file or contract | Owner and handoff |
| --- | --- |
| Migrations and PostgreSQL role/table setup | T02a, then T02b. Later schema changes require a new forward migration coordinated with this owner. |
| `src/db/types.ts`, `src/auth/*` | T03, then release to dependent tasks. |
| `src/build-app.ts` | T03 first, then T06. No concurrent edits. |
| Assistant/Slack/property route changes | T04. Do not mix Stocktake business rules into these files. |
| `public/shell.js`, shared `style.css`, existing HTML pages | T05. Later screens use scoped CSS and feature modules. |
| `types.ts`, error shapes and response contracts | T06 owns the initial implementation. Any change requires all affected API/UI owners to agree first. |
| `counts.ts`, `count-routes.ts` | T11 → T13 → T16 → T19 → T20. |
| `requests.ts`, `request-routes.ts` | T15 → T17 → T18 → T19 → T20. |
| `images.ts` | T12 → T13 → T18. Purge uses the shared lifecycle through its own file. |
| `catalogue-routes.ts` | T08, then T13. |
| `public/stocktake/count.js` | T22a, then T22b, then T23. |
| `public/stocktake/orders.js` | T24, then T25, then T26. |
| `public/stocktake/catalogue.js` | T27, then T28. |
| `package.json`, lockfile, browser config and CI | T31a. Coordinate any earlier justified dependency change first. |
| Shared fixture helper | T02a and T02b establish it. Later fixture changes are queued through one owner. |
| Architecture and release documents | T32, after implementation contracts settle. |

Before handing a task to another worktree, merge its contract changes and publish its passing checks. Do not have parallel branches independently redefine JSON fields, sequence names, lock identities or migration order.

## 10. Known-risk verification

The review log is a risk register, not evidence that this plan or implementation has passed review.

| Review findings | Required proof | Tasks |
| --- | --- | --- |
| ST-01, ST-09, ST-35, ST-36, ST-38, ST-39, ST-43 | Cross-supplier replacement, unchanged carried snapshots, effective-supplier follow-up and late/off-day preservation | T08, T15, T16, T30 |
| ST-02, ST-19, ST-31 | Never-reused revisions; stale offline entries remain stale after reload and delivery | T11, T19, T22, T30 |
| ST-03 | Every relevant mutation uses the same lock before checking state | T06, T30 |
| ST-04, ST-44 | No raised confirmed quantity; only unfinished incoming lines can be adjusted or received; multi-line receipt validates atomically | T18, T19, T30 |
| ST-05, ST-10, ST-15, ST-20, ST-33, ST-37 | Current identities, Admin-only usage, no role flash, Slack retry checks, account-deletion socket closure and safe malformed cookies | T03–T05, T30, T31 |
| ST-06 | Maximum valid calculations fit database storage | T02, T07 |
| ST-07, ST-14 | Shared database setup; explicit schema assertions; SQLite limited to supported access/unavailable behavior | T02, T06, T30 |
| ST-08, ST-18, ST-21, ST-29, ST-30 | Correct correction creation, discard, own-item scope and refusal after discard | T11, T16, T23 |
| ST-11, ST-25, ST-27, ST-45 | Read-time expiry, hourly bounded purge, system audit and Preview scheduler proof | T14, T31, T32, release steps |
| ST-12, ST-13, ST-26, ST-41, ST-42 | One item-photo asset, complete JPEG checks, authenticated cache validation, immediate revocation and usable-photo readiness | T12, T13, T16 |
| ST-16 | Exactly three review outcomes, with a separate No PAR note | T23, T31 |
| ST-17 | Weekend-cover adequacy answered before launch | Q2, T32 |
| ST-22 | Submission retries replay the stored response | T16, T30 |
| ST-23, ST-24, ST-32 | Metadata before upload, atomic evidence attachment, expired/reused evidence refused | T12, T18 |
| ST-28 | Supplier cannot save an empty order-day set | T02, T08, T27 |
| ST-34 | Document the accepted boundary: a manual role edit affects an existing socket when it reconnects. New upgrades check current identity; Stocktake uses polling. | T03, T32 |
| ST-40 | Cached Slack replies after relinking are a separate existing issue. Record the follow-up; do not claim that role rechecking solves recipient identity binding. | T04, T32 |

## 11. Requirement coverage

T30 verifies API/database behavior across the feature. T31 verifies browser behavior. The tables below identify the specific implementation tasks as well.

### Functional requirements

| PRD ID | Coverage | Tasks |
| --- | --- | --- |
| FR-01 | Create Storekeeper/Purchasing accounts | T02, T03, T09, T29 |
| FR-02 | Server permission checks on every action | T03–T06, T09, T13, T14, T30 |
| FR-03 | Complete item maintenance | T08, T27, T28 |
| FR-04 | Supplier maintenance | T08, T27 |
| FR-05 | Deactivate/reactivate; retain history | T08, T11, T20, T27, T28 |
| FR-06 | Approved initial Catalogue | T10 |
| FR-07 | Missing-data indicators | T08, T10, T27 |
| FR-08 | Global High TO and item percentages | T07, T08, T28 |
| FR-09 | Persistent switch; unchanged saved PAR | T07, T08, T28 |
| FR-10 | Changes apply at next submission | T08, T16 |
| FR-11 | High TO labels and activation date | T20–T25, T28 |
| FR-12 | All due active items, by category | T07, T11, T22, T31 |
| FR-13 | Separate shelf/storage and total | T07, T11, T22 |
| FR-14 | Autosave and resume | T11, T22 |
| FR-15 | Unconfirmed prefills, receipts and blanks | T11, T19, T22 |
| FR-16 | Completeness before submission | T11, T16, T23 |
| FR-17 | Receipt workflow and nonblocking reminder | T11, T19, T22, T26 |
| FR-18 | Count history | T13, T20, T29 |
| FR-19 | Supplier-grouped calculated requests | T07, T15, T16, T23 |
| FR-20 | Scoped pending replacement | T15, T16 |
| FR-21 | No PAR means no automatic order | T07, T15, T16, T23 |
| FR-22 | No supplier holding and later assignment | T08, T15, T17, T25 |
| FR-23 | Order without price; No price label | T15, T20, T24, T25 |
| FR-24 | Approve/drop/reject with reasons | T17, T25 |
| FR-25 | Approval creates incoming | T17, T25 |
| FR-26 | Refuse replaced request approval | T15, T17, T25 |
| FR-27 | Linen uses normal approval flow | T17, T19, T25 |
| FR-28 | Receive quantities into stock | T19, T26 |
| FR-29 | Short findings and untouched incoming | T19, T20, T24, T26 |
| FR-30 | Lower confirmed quantity, evidence, closure | T12, T18, T25 |
| FR-31 | Status, dates, quantities, reasons/evidence | T17–T20, T24–T26 |
| FR-32 | Shared structured operations | T06, T11, T15–T20, T30 |
| FR-33 | Automatic Capital Linen cover | T07, T08, T10, T16 |
| FR-34 | Editable cover day/percentage | T08, T27 |
| FR-35 | Cover labels and applied percentage | T11, T20–T25 |
| FR-36 | Nine areas, corrections, 90-day retention | T11–T14, T16, T23, T29 |
| FR-37 | Initial supplier order days | T07, T10, T15, T16 |
| FR-38 | Editable order days | T08, T27 |
| FR-39 | Off-day shortage and next order day | T07, T15, T16, T23 |
| FR-40 | Editable count frequency | T08, T28 |
| FR-41 | Overdue and follow-up counts | T07, T08, T11, T15–T19 |
| FR-42 | Add an active item not due | T01, T11, T22 |
| FR-43 | Admin item photos across screens | T12, T13, T20–T22, T24, T27, T28 |
| FR-44 | Live server-backed count preview | T07, T11, T22 |
| FR-45 | Complete editable review and three results | T16, T23 |
| FR-46 | Sequential PO references and history | T15, T20, T23–T25 |

### Non-functional requirements

| PRD ID | Coverage | Tasks |
| --- | --- | --- |
| NFR-01 | 390 px counting without horizontal scrolling | T05, T21–T29, T31 |
| NFR-02 | Visible unsaved state and retry without retyping | T11, T21–T23, T31 |
| NFR-03 | No duplicate submit/approve/receive effects | T02, T06, T15–T19, T30, T31 |
| NFR-04 | Permanent actor/time events and audit logs | T02, T06, T08, T09, T14, T16–T19, T30 |
| NFR-05 | Keyboard, labels, contrast and non-color status | T05, T21–T29, T31 |
| NFR-06 | English interface | T05, T21–T29, T31 |

### Acceptance criteria

| PRD ID | Acceptance proof | Tasks |
| --- | --- | --- |
| AC-01 | Full role/action matrix, including direct requests and operations | T03–T06, T09, T30 |
| AC-02 | 232 unique items and 30 suppliers | T10, T27 |
| AC-03 | New PAR affects next count; old requests unchanged | T08, T16, T28 |
| AC-04 | Inactive item absent from new count, readable in history | T08, T11, T20 |
| AC-05 | Every PRD calculation example matches | T07, T16 |
| AC-06 | High TO off, 15% versus 0%, stock above PAR | T07, T08, T28 |
| AC-07 | Saved count survives leave/reopen and failure | T11, T22, T31 |
| AC-08 | Named missing item; unconfirmed prefill; explicit zero; not-due exclusion | T11, T16, T22, T23 |
| AC-09 | Bath Towel pending 25 becomes 30; one current request | T15, T16 |
| AC-10 | Replaced approval fails; one version incoming | T17, T25, T30 |
| AC-11 | Separate Shampoo/Conditioner receipts | T19, T26 |
| AC-12 | Approved 10/received 8 is Short 2; confirmed 8/received 8 is not Short | T19, T26 |
| AC-13 | No PAR produces no order; No supplier cannot approve | T07, T15–T17, T23, T25 |
| AC-14 | Rejected request and reason visible to Storekeeper | T17, T20, T24 |
| AC-15 | Linen shortage, approval and receipt | T17, T19, T25, T26 |
| AC-16 | Complete 232-item count at 390 px | T22, T23, T31 |
| AC-17 | Thursday cover only for Capital Linen; changed day works | T07, T08, T27 |
| AC-18 | Reduce 10 to 8; next shortage 2; receive 8 | T18, T19, T25, T26 |
| AC-19 | Drop one of three; other two incoming; reason visible | T17, T20, T24, T25 |
| AC-20 | Required reduction reason and visible evidence | T12, T18, T25 |
| AC-21 | Named missing area; submitted photos open | T13, T16, T23, T29 |
| AC-22 | Incoming reminder does not block counting | T11, T22, T26 |
| AC-23 | Tuesday Capital Linen only; Thursday both suppliers | T07, T15, T16, T23 |
| AC-24 | Steady-state due counts 25/62/88/232 | T07, T10, T11 |
| AC-25 | Monthly item Short Tuesday is due Thursday | T07, T19 |
| AC-26 | Uncounted Oven Cleaner pending line unchanged | T15, T16 |
| AC-27 | Correction without photos; expiry preserves count | T11, T13, T14, T16, T29 |
| AC-28 | Last-count plus receipt prefill; edit/confirm counts it | T11, T19, T22 |
| AC-29 | Upload/remove photo reflected across required screens | T13, T22, T24, T27, T28 |
| AC-30 | Biscuits preview: on hand 15, PAR 16, order 1 | T07, T11, T22 |
| AC-31 | OK/Order N/No supplier and editable review rows | T16, T23 |
| AC-32 | Next PO allocated; replaced request retains its PO | T15, T20, T24 |

## 12. Ordered release and approval gates

Implementation approval does not authorize hosted changes or merging. Prepare the concrete release package first, then request the separate approvals below.

### Step 1 — Approve the plan

The owner reviews and approves this plan. This is approval to implement the agreed scope, not to change hosted services.

### Step 2 — Complete local implementation and review

Finish T01–T32. Require:

- V1–V6 passing.
- Every PRD coverage row backed by evidence.
- Every screen opened at both widths by the browser tests.
- No unresolved critical access, concurrency or data-loss issue.
- Stage 6 final review under [CLAUDE.md](../../../CLAUDE.md). Stage 5, the visual check, is skipped by the owner's decision.
- A PASS verdict, or documented fixes followed by re-review.

### Step 3 — Obtain separate approval for Preview changes

Present the exact migration files, app revision, storage configuration, scheduler scripts and synthetic test procedure.

After approval:

1. Apply the two migrations to the isolated Preview target.
2. Configure private storage and server settings.
3. Deploy the reviewed application revision.
4. Import synthetic data and create synthetic accounts.
5. Run the complete web flow and access checks.
6. Enable the hourly purge schedule in Preview.
7. Prove scheduled deletion, retry after storage failure, expired-photo denial, retained count history and retained evidence.
8. Record the result before requesting Production approval.

Do not first test the scheduler in Production.

### Step 4 — Resolve launch questions and run a preflight

Obtain answers to Q1 and Q2. Confirm storage allowance and operational ownership.

List the current row counts of the nine old tables. On 12 December 2026 they were:

| Legacy table | Rows |
| --- | ---: |
| `stock_items` | 232 |
| `stocktake_sessions` | 2 |
| `stock_counts` | 2 |
| `purchase_orders` | 1 |
| `purchase_order_lines` | 9 |
| `deliveries` | 0 |
| `delivery_lines` | 0 |
| `soiled_linen_reports` | 0 |
| `tool_access` | 0 |

The owner confirmed on 12 December 2026 that these nine tables hold only test data. They may be dropped without a data backup and without further approval. If the counts have grown since then, stop and ask, because someone may have started using them.

Make a normal private export of the rest of the schema before the migration. It holds real accounts and properties. Keep it out of the repository.

### Step 5 — Obtain approval for the Production release

Show the owner the Preview results, the exact migration and application revisions, the import dry-run totals and the rollback procedure. One approval covers Steps 6 and 7.

**Dropping the old tables is permanent.** Rolling back the application does not restore them. The app can be rolled back on its own, because the current version works with the new schema.

### Step 6 — Apply the approved migrations

Apply only the reviewed migrations, in order:

1. Drop legacy tables: `delivery_lines`, `deliveries`, `purchase_order_lines`, `purchase_orders`, `stock_counts`, `stocktake_sessions`, `soiled_linen_reports`, `stock_items`, `tool_access`.
2. Expand roles and create the new Stocktake schema.

Stop on an unexpected dependency. Do not add `CASCADE` to force the migration through.

Verify the schema, grants, events permissions and existing application behavior before proceeding.

### Step 7 — Activate Production

Continue only if the checks in Step 6 pass:

1. Configure the private bucket and server settings.
2. Deploy the approved application revision.
3. Run the private Catalogue import as a dry run, then for real.
4. Verify approved aggregate totals, frequencies, corrected linen assignments and starting settings.
5. Create the owner-approved Storekeeper and Purchasing accounts.
6. Enable the already-proven hourly purge schedule.
7. Check role destinations, a complete operational flow and existing Admin/Cleaner functions.
8. Record the release outcome without private data.

### Step 8 — Monitor and retain recovery options

Monitor failed saves, rejected stale operations, image cleanup backlog and unexpected duplicate requests.

Keep the private export for as long as the owner decides. An application rollback leaves the new database and cannot recover the deleted legacy records.

After four weeks, review duplicate-order incidents and count durations with the owner. Do not change frequencies, PAR values or cover percentages automatically.