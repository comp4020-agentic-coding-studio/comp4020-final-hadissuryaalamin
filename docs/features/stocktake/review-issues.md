# Stocktake: review issues

Opus raises an issue here when a review finds something to change. The worker fixes it and records the commit. Opus checks the fix and closes it. Do not delete issues. Closed ones stay as a record.

## How the cycle works

1. **Opus reviews** the diff against [PRD.md](PRD.md), [system-design.md](system-design.md), [contracts.md](contracts.md) and [plan.md](plan.md). It adds one entry below for each problem, with status `open`.
2. **The worker fixes** each `open` issue, one commit per issue or per small group. It sets the status to `fixed`, adds the commit hash and writes in Fix how it checked the change. It never marks an issue `closed`.
3. **Opus verifies** each `fixed` issue. It sets `closed` if the problem is gone, or sets `open` again with a note on what is still wrong.
4. A worker that disagrees with an issue sets `disputed` and explains why. It does not change the code. Opus then decides.

## Severity

| Level | Meaning |
| --- | --- |
| high | Wrong data, a permission gap, lost data, or a requirement that does not work |
| medium | A requirement is only partly met, or a failure case is not handled |
| low | A small mismatch with the design, a unclear name, or a missing test for something minor |

## Issues

Issue IDs run R-001, R-002 and so on. Use this layout for each one:

```text
### R-001: short title
- Status: open | fixed | closed | disputed
- Severity: high | medium | low
- Task: T07
- Requirement: FR-33, AC-17
- Where: src/features/stocktake/schedule.ts:42
- Problem: what is wrong, and what happens because of it
- Verify: the exact check that shows the problem is gone
- Fix: (worker) what changed and how it was checked
- Commit: (worker) short hash
- Review: (Opus) the date and the result
```

### R-001: HTML escaping helpers leave quotes unescaped, enabling attribute-breakout XSS and truncating quoted names
- Status: closed
- Severity: high
- Task: T21, T05
- Requirement: FR-02, FR-03, FR-08, FR-30, NFR-06
- Where: public/stocktake/components.js:5-9, public/shell.js:79-83 (interpolated inside double-quoted attributes at public/stocktake/item-editor.js:96,100,111, public/stocktake/high-to.js:62, public/stocktake/count.js:167,249, public/stocktake/catalogue.js:139,168, public/stocktake/suppliers.js:87,89,91,93, public/stocktake/purchasing.js:153, public/stocktake/orders.js:75, public/stocktake/accounts.js:50)
- Problem: `StocktakeComponents.escape` and `StayCrew.escapeHtml` use `div.textContent = value; return div.innerHTML;`, which escapes `&`, `<`, and `>` but never escapes `"` or `'`. Interpolating `C.escape(...)` inside `value="..."`, `aria-label="..."`, `data-category="..."`, or `alt="..."` allows attribute-injection XSS without angle brackets (for example, `12" Squeegee" autofocus onfocus="alert(1)`) and truncates legitimate inch-mark item names (such as `14" Mop Head` becoming `14`) when opened and saved in S14.
- Verify: Escape `"` (`&quot;`) and `'` (`&#39;`) in `public/stocktake/components.js` and `public/shell.js`. Add unit tests in `src/features/stocktake/browser-components.test.ts` and `src/features/stocktake/browser-item-editor.test.ts` proving `14" Mop" autofocus onfocus="alert(1)` produces a single escaped attribute value with no injected attributes. Run V1, V2, V6.
- Fix: Replaced the `div.innerHTML` escaping in `public/stocktake/components.js` and `public/shell.js` with a character map that escapes `&`, `<`, `>`, `"` and `'`. Added quote tests in `browser-components.test.ts` for both `StocktakeComponents.escape` and `StayCrew.escapeHtml`, and a `browser-item-editor.test.ts` case that parses `formHtml` output for `14" Mop" autofocus onfocus="alert(1)"` and asserts the name value round-trips with no injected `autofocus`/`onfocus` attributes. Checked with `pnpm typecheck`, `pnpm test:unit` (839 passed) and the focused vitest run.
- Commit: 295de84
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-002: Missing /stocktake/images.js on Catalogue and Orders pages crashes S14 item photo upload and skips S8 evidence resizing
- Status: closed
- Severity: high
- Task: T28, T25
- Requirement: FR-43, FR-30, AC-20, AC-29, SA-19
- Where: public/stocktake-catalogue.html:16-24, public/stocktake/catalogue.js:384, public/stocktake/item-editor.js:215-216, public/stocktake-orders.html:17-24, public/stocktake/purchasing.js:677-683
- Problem: Neither `public/stocktake-catalogue.html` nor `public/stocktake-orders.html` includes `<script src="/stocktake/images.js"></script>`. On Catalogue, `window.StocktakeImages` is `undefined`, so `StocktakeItemEditor.uploadPhoto` (`images.toJpeg(file, "item")`) throws `TypeError` on every item photo upload — breaking FR-43 / AC-29 completely in the browser. On Orders, `purchasing.js:677` falls back to sending the raw `File` without resizing to 1,600 px, converting to JPEG, or stripping EXIF/location data (`system-design.md` §8), causing >4 MB or non-JPEG camera photos to fail with 413/415.
- Verify: Load `/stocktake/images.js` in both `public/stocktake-catalogue.html` and `public/stocktake-orders.html` before the feature modules. Add end-to-end Playwright coverage in `spec/browser/stocktake.spec.ts` uploading an item photo in S14, verifying its `<img src="/api/stocktake/images/...">` across Catalogue, Count, and Orders, removing it (`AC-29`), and uploading evidence on S8 (`AC-20`). Run V1, V2, V6.
- Fix: Added `<script src="/stocktake/images.js"></script>` after `components.js` on `public/stocktake-catalogue.html` and `public/stocktake-orders.html`, so `StocktakeImages` exists before `item-editor.js` and `purchasing.js`. Added a `page scripts` test in `browser-components.test.ts` that reads both pages and asserts `images.js` loads before the module that resizes photos. Checked with the focused vitest run, `pnpm typecheck` and `pnpm test:unit`. The end-to-end photo upload/removal and S8 evidence coverage requested here is part of the R-006 browser-suite work.
- Commit: 3c5a1dc
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-003: S14 Item Editor cannot deactivate items and silently reactivates inactive items on save
- Status: closed
- Severity: high
- Task: T28
- Requirement: FR-05, AC-04, SA-04
- Where: public/stocktake/item-editor.js:122-126, public/stocktake/item-editor.js:144,156, public/stocktake/components.js:93-100
- Problem: `item-editor.js:122-126` renders the Active switch with `C.switchControl({ id: "st-item-active", ... })`, which outputs `<input type="checkbox" role="switch" id="st-item-active">` without `name="active"`. `readForm` (`item-editor.js:144,156`) queries `input[name="active"]`, always receives `null`, and always returns `active: true`. Admins cannot deactivate an item through S14, and saving any edit on an inactive item silently reactivates it. (`browser-item-editor.test.ts:189` masked this by hand-writing `<input type="checkbox" name="active">` instead of parsing `formHtml(...)`.)
- Verify: Read `#st-item-active` (or emit `name` in `switchControl`) in `public/stocktake/item-editor.js:144`. Update `src/features/stocktake/browser-item-editor.test.ts` to run `readForm` against DOM generated by `formHtml(...)` with `active` checked and unchecked, and test item deactivation in `spec/browser/stocktake.spec.ts` (`AC-04`). Run V1, V2, V6.
- Fix: Added an optional `name` to `StocktakeComponents.switchControl` and passed `name: "active"` from the S14 form, so `readForm` finds the checkbox and returns the real active state instead of always `true`. Replaced the hand-written form in `browser-item-editor.test.ts` with DOM generated by `formHtml`, and added a checked/unchecked Active test. Checked with the focused vitest run, `pnpm typecheck`, `pnpm test:unit` (841 passed) and `pnpm test:stocktake-ui` (16 passed, 16 skipped; the desktop project skip is R-006). The browser deactivation check requested here belongs to the R-006 suite work.
- Commit: 89715a1
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-004: Receiving goods during an open count skips revision increment when storage is blank, permitting stale offline saves to double-order
- Status: closed
- Severity: high
- Task: T19
- Requirement: FR-14, FR-15, FR-28, NFR-02, NFR-03, AC-07 (ST-02, ST-31)
- Where: src/features/stocktake/requests.ts:861-874
- Problem: `system-design.md` §6, `contracts.md` §7 (Q3), and `plan.md` T19 require a delivery receipt during an open count to keep a blank `storage` value blank while **always** clearing `confirmed` and issuing a new `revision`. `addReceiptToOpenCount` puts `AND line.storage IS NOT NULL` in the `WHERE` clause (`requests.ts:871`), so when `line.storage` is `NULL` on the server (e.g. first count or only shelf saved so far), receiving goods drops `incoming` to 0 without incrementing `line.revision`. A Storekeeper's offline pre-delivery draft typed against that initial revision will then be accepted by `saveLine` without `409 line_changed`, omitting the delivered stock from both `on_hand` and `incoming` and double-ordering it.
- Verify: Move the null check in `addReceiptToOpenCount` (`src/features/stocktake/requests.ts:861-874`) from `WHERE` into `SET storage = CASE WHEN line.storage IS NULL THEN NULL ELSE line.storage + $2 END` so `confirmed = false` and `revision = nextval(...)` always execute for open-count lines. Extend `integration/postgres/stocktake-receipts.test.ts:373-385` to assert `after.revision > before.revision` and `409 line_changed` on a stale `saveLine`. Run V1, V2, V3.
- Fix: Moved the blank-storage check from the `WHERE` clause into `SET storage = CASE WHEN line.storage IS NULL THEN NULL ELSE line.storage + $2 END` in `addReceiptToOpenCount`, so every open-count line now clears `confirmed` and takes a new `revision` even when storage is blank. Extended the empty-storage receipt test to capture the revision before the receipt, assert `after.revision > before.revision`, and assert a stale `saveLine` with the old revision rejects with `line_changed`. Checked with `pnpm check:postgres` (267 database tests and 49 running-server tests passed), `pnpm typecheck` and `pnpm test:unit` (841 passed).
- Commit: 69265f4
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-005: Deleting a Cleaner account never closes their open WebSockets (disconnectUser is never called)
- Status: closed
- Severity: high
- Task: T04
- Requirement: FR-02, AC-01 (ST-20)
- Where: src/features/preferred-property/admin-routes.ts:176-212, src/realtime/broadcast.ts:24-34
- Problem: `plan.md` T04 and §10 `ST-20` (High) require closing a deleted Cleaner's open WebSockets after successful account deletion. T03 added `disconnectUser(userId)` to `src/realtime/broadcast.ts`, but `admin-routes.ts` never imports or calls it. When `DELETE /api/cleaners/:id` succeeds, the deleted Cleaner's open `/ws` connection stays registered and continues receiving `ranks:changed`, `pick:claimed`, and `pick:released` broadcasts.
- Verify: Call `disconnectUser(cleanerId)` after successful deletion in `src/features/preferred-property/admin-routes.ts` (both PostgreSQL and SQLite paths, before `broadcast`). Add a running-server test in `spec/realtime.test.ts` proving a Cleaner's open WebSocket closes on `DELETE /api/cleaners/:id` and receives no subsequent broadcasts. Run V1, V2, V3.
- Fix: Imported `disconnectUser` in `admin-routes.ts` and call it with the deleted cleaner's id after a successful delete on both the PostgreSQL path (before `broadcast`) and the SQLite path. Added a `closed` promise to the `SocketHandle` test helper and a `spec/realtime.test.ts` case that opens a Cleaner socket, deletes the account, waits for the socket to close, then triggers a `ranks:changed` broadcast and asserts the deleted socket received none. Added `disconnectUser: vi.fn()` to the `src/admin-routes.test.ts` broadcast mock so the SQLite delete tests keep passing. Checked with `pnpm check:postgres` (267 database tests and 50 running-server tests passed, including the new socket-close case), `pnpm typecheck` and `pnpm test:unit` (841 passed).
- Commit: ec08e8c
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-006: V6 browser suite skips the desktop project, fails on 6 of 7 calendar weekdays, omits required S1–S16 screens/states, and lacks 44 px target checks
- Status: closed
- Severity: high
- Task: T31b, T31a
- Requirement: FR-01–FR-46, NFR-01, NFR-02, NFR-05, AC-04, AC-16, AC-18–AC-21, AC-28–AC-31
- Where: spec/browser/stocktake.spec.ts:36-38,111-129,189-201,294-440, playwright.stocktake.config.ts:20-23, scripts/test-stocktake-ui.ts:50-88
- Problem: Four verification gaps in V6 (`pnpm test:stocktake-ui`):
  1. `playwright.stocktake.config.ts:20-23` defines `desktop` and `phone` projects, but `stocktake.spec.ts:36-38` skips every test when `project.name !== "phone"` (`16 passed, 16 skipped`), preventing even the 4 role sign-in smoke tests (`lines 189-201`) from running at 1440×900.
  2. The runner uses the live wall-clock Sydney weekday and `stocktake.spec.ts:111-129,300` hardcodes `enableSundayOrdering(page, 2)` (`order_days: [1, 4, 7]`) because 13 Dec 2026 was Sunday. On Tue/Wed/Fri/Sat (ISO days 2, 3, 5, 6), Supplier 2 creates no pending request, so `"renders S6-S10 orders at 1440 px"` (`line 437`) fails with 0 pending requests left. On Mon/Thu (days 1, 4), the 232-item count also creates the read-only `"No supplier"` request last (returned first by `ORDER BY r.id DESC`), so `.st-request-card.first()` (`line 379`) lacks `"Approve order"` and fails at `line 380`.
  3. At 1440×900, S1 ("Count not started" with due items/reminder) and S2 regular 3-column count are never opened because the shared DB already submitted today's count at 390 px, and S3 at 1440×900 (`lines 352-354`) injects `innerHTML` instead of navigating. Across both widths, S4 not-ready, S7 drop/reject/No-supplier/replaced, S8 adjust+evidence, S12 supplier dialog, and S14 photo upload/deactivation are untested.
  4. Despite Stage 5 visual review being skipped and plan §1/§6/T31b mandating measurable browser checks including ≥ 44 px touch targets, `stocktake.spec.ts` performs zero 44 px bounding-box checks.
- Verify: Make V6 weekday-independent across all 7 ISO weekdays; remove the dead skipped project (either run one Playwright project that explicitly tests both viewports, including sign-in at both widths, or isolate state per project); open every S1–S16 screen genuinely at both 390×844 and 1440×900 including S1/S2/S3 regular count at 1440 px, S4 not-ready, S7 drop/reject/No-supplier/replaced, S8 adjust+evidence, S12 supplier form, and S14 item photo + deactivation; and assert ≥ 44 px touch target dimensions on interactive controls. Run V6.
- Fix: Removed the `project.name !== "phone"` skip; the spec now runs once and sets both viewports itself. Reordered the count tests so the 1440 px test opens S1/S2/S3/S4-not-ready first and leaves the count open, then the 390 px test resumes, uploads the remaining photos, and submits. Added a 390 px correction test that replaces the supplier-2 request. Made ordering weekday-independent: the runner already seeds supplier 1 with all 7 order days; the correction test now calls `enableDailyOrdering(page, 2)` (order_days 1–7) instead of `enableSundayOrdering`, and the orders flow finds the pending supplier, No-supplier, and replaced requests by status/name instead of `.first()`. Added S7 drop/restore/reject/No-supplier/replaced, S8 adjust+evidence, S12 supplier form, S14 item photo+deactivation, and S4 not-ready. Added `expectTouchTargets` (≥44 px width and height) on every screen and dialog; added `.st-page .segmented button { min-width: 2.75rem }` so the "All" tab meets 44 px. Checked with `pnpm test:stocktake-ui` (18 passed), `pnpm typecheck`, `pnpm test:unit` (841 passed), `git diff --check`.
- Commit: a08f054
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-007: Sign-out (#logout) button is unwired on all five Stocktake pages, and Admin has no UI navigation link into Stocktake
- Status: closed
- Severity: medium
- Task: T05, T22a, T24, T27, T29
- Requirement: FR-02, NFR-05, AC-01, SA-02 (ST-26)
- Where: public/shell.js:44-59,141, public/session.js:71-79, public/stocktake-count.html, public/stocktake-orders.html, public/stocktake-catalogue.html, public/stocktake-history.html, public/stocktake-accounts.html, public/admin.html:177-186
- Problem: `public/shell.js:141` renders `<button id="logout">Sign out</button>` without a listener; unlike the six existing HTML pages, none of the five `public/stocktake-*.html` pages wires `#logout`, so Storekeeper and Purchasing users cannot sign out at all (`ST-26`, T05). In addition, `NAV.admin` (`shell.js:44-50`) and `admin.html` contain no link to `/stocktake-catalogue.html` or `/stocktake-orders.html`, so an Admin signing in has no UI navigation into Stocktake.
- Verify: Wire `#logout` in shared shell/session code (avoiding duplicate POSTs on existing pages) so Sign out works on all pages, and add a Stocktake link to `NAV.admin` (and/or `admin.html`). Cover sign-out and Admin → Stocktake → Administration navigation in `spec/browser/stocktake.spec.ts`. Run V1, V2, V6.
- Fix: Moved the sign-out handler into `public/shell.js`, which every page loads, so `#logout` now POSTs `/logout` and returns to `/` on all five Stocktake pages. Removed the identical inline handler from `admin.html`, `cleaner.html`, `cleaners.html`, `home.html`, `properties.html` and `reviews.html` so no page posts twice. Added `["stocktake", "/stocktake-catalogue.html", "Stocktake", "check"]` to `NAV.admin`. Added a `shared shell` unit test in `browser-components.test.ts` (one POST per click, Admin nav links to Stocktake) and a `spec/browser/stocktake.spec.ts` case that signs in as Admin, opens Stocktake from the nav, checks the Administration link, signs out and asserts `/api/session` returns 401 at both widths. Checked with `pnpm typecheck`, `pnpm test:unit` (843 passed) and `pnpm test:stocktake-ui` (19 passed).
- Commit: 69b90ac
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-008: Order screens omit Weekend cover and per-item High TO labels, and S9 omits item photos/placeholders
- Status: closed
- Severity: medium
- Task: T24, T25, T26
- Requirement: FR-11, FR-35, FR-43, AC-17, AC-29, SA-15
- Where: public/stocktake/purchasing.js:31-35,95,249,278, public/stocktake/request-view.js:44-66, public/stocktake/receiving.js:76-101
- Problem: `FR-11` and `FR-35` require order screens to show when High TO and weekend cover apply along with each item's applied percentage (`SA-15`). `purchasing.js` combines `high_to_pct + cover_pct` into an unlabeled `+N%`, omits any Weekend cover notice/label when `cover_pct > 0`, and passes no `{ increase }` to `C.itemIdentity`; `request-view.js` shows neither High TO nor Weekend cover. In addition, `FR-43` and `plan.md` §5 (`line 239`) require item photos/placeholders on all order screens, but S9 (`receiving.js:79-94`) renders plain item names without `C.itemIdentity(line)`.
- Verify: Display explicit `"High TO +X%"` and `"Weekend cover +Y%"` labels/notices on S7 (`purchasing.js`) and S10 (`request-view.js`), and render `C.itemIdentity(line)` on S9 (`receiving.js`). Update `browser-purchasing.test.ts`, `browser-orders.test.ts`, and `browser-receiving.test.ts`. Run V1, V2, V6.
- Fix: Added `increaseLabel(line)` to `purchasing.js` and `request-view.js`, which returns `"High TO +X%"`, `"Weekend cover +Y%"` or both, and passed it as `{ increase }` to `C.itemIdentity` on S7, S8 and S10. Rewrote `parBreakdown` so the PAR line names each increase (`PAR 50 + High TO 15% + Weekend cover 10% = 63`) instead of an unlabeled `+N%`. S9 (`receiving.js`) now renders `C.itemIdentity(line)` for both open and finished lines, so the item photo or "No photo" placeholder appears. Added tests in `browser-purchasing.test.ts` (both labels, weekend-only when High TO is off, labeled PAR breakdown), `browser-orders.test.ts` (S10 labels) and `browser-receiving.test.ts` (photo and placeholder). Checked with `pnpm typecheck`, `pnpm test:unit` (847 passed) and `pnpm test:stocktake-ui` (19 passed).
- Commit: ac6c94e
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-009: Direct online 409 line_changed responses in count.js saveLine and confirmLine do not display the conflict panel
- Status: closed
- Severity: medium
- Task: T22b
- Requirement: FR-14, FR-15, NFR-02, AC-07 (ST-02, ST-31)
- Where: public/stocktake/count.js:601-622,686-707
- Problem: `system-design.md` §6/§10 and `contracts.md` §7 (Q4) require showing both local and server values when a save or confirm is refused with `409 line_changed`. `count.js` only checks `error.code === "line_changed"` inside `retry()` (`line 639`). An online `saveLine` conflict (`lines 616-621`) is shown as an offline `"Not saved"` draft until the user clicks `"Retry save"` a second time, and a `confirmLine` conflict (`lines 703-706`) discards `error.details.line` altogether, leaving the stale revision and pre-delivery numbers stuck on screen with no conflict or reload UI.
- Verify: Handle `error.code === "line_changed" && error.details?.line` directly in `saveLine` and `confirmLine` in `public/stocktake/count.js`. Add unit tests in `src/features/stocktake/browser-drafts.test.ts` for first-attempt `409 line_changed` on both `saveLine` and `confirmLine`. Run V1, V2, V6.
- Fix: `saveLine` and `confirmLine` now check `error.code === "line_changed" && error.details.line` in their own catch blocks, so a first-attempt `409` sets `state.conflict` and renders the "This item changed" panel with both the local and server shelf/storage values instead of an offline "Not saved" draft or a silent stale line. `saveLine` still keeps the draft so Retry and the review guard keep working; `confirmLine` uses the current line values as the local side. Added two `browser-drafts.test.ts` cases: a first `PUT` returning `409 line_changed` shows the panel and keeps the draft, and a refused `/confirm` shows the panel with the on-screen and server values. Checked with the focused vitest run (14 passed), `pnpm typecheck`, `pnpm test:unit` (849 passed), `pnpm test:stocktake-ui` (19 passed) and `git diff --check`.
- Commit: 883db96
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-010: Count history list overcounts removed/unattached photos and S15 count detail photos cannot be opened
- Status: closed
- Severity: medium
- Task: T20, T29
- Requirement: FR-18, FR-36, AC-21, NFR-05
- Where: src/features/stocktake/queries.ts:169-170, public/stocktake/history.js:86-103,192-201
- Problem: First, `listCounts` (`queries.ts:169-170`) counts `SELECT count(*)::int FROM staycrew.stocktake_images img WHERE img.count_id = c.id` without filtering out unattached failed uploads (`attached_at IS NULL`) or photos explicitly removed/replaced before submission (`deleted_at IS NOT NULL` while non-expired), disagreeing with `readCountPhotos` (`images.ts:331-333`). Second, `AC-21` ("After submission, the photos can be opened from that count") and `plan.md` §5 S15 / §6 require opening submitted area photos in the accessible viewer (`StocktakeComponents.photoViewer`, `components.js:198`), which is never called anywhere; `history.js:91-93` renders non-clickable thumbnails.
- Verify: Align `photo_count` in `src/features/stocktake/queries.ts:169-170` with `readCountPhotos` (`kind = 'count_area'`, `attached_at IS NOT NULL`, and `deleted_at IS NULL OR expired`), and wire usable area photos in `public/stocktake/history.js` to open `StocktakeComponents.photoViewer` via a keyboard-accessible button. Add tests in `integration/postgres/stocktake-queries.test.ts` and `src/features/stocktake/browser-history-accounts.test.ts`. Run V1, V2, V3, V6.
- Fix: Aligned `photo_count` in `listCounts` with `readCountPhotos`: it now counts only `kind = 'count_area'` rows that are attached and not removed, while expired photos still count. Added an integration test with one attached, one unattached and one deleted photo. Wired usable S15 area photos to a keyboard-accessible button that opens `StocktakeComponents.photoViewer`, with a jsdom test that clicks the thumbnail and asserts the viewer image. Checked with `pnpm check:postgres` (268 database tests and 50 running-server tests passed), `pnpm typecheck`, `pnpm test:unit` (850 passed) and `git diff --check`.
- Commit: b013ce8
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-011: S13 High TO percentage input treats blank as 0% and replaces validation errors with a generic failure message
- Status: closed
- Severity: low
- Task: T28
- Requirement: FR-08, NFR-02
- Where: public/stocktake/high-to.js:108-115, public/stocktake/catalogue.js:406-419,513-515
- Problem: In `StocktakeHighTo.savePct`, `Number("")` evaluates to `0`, so clearing a percentage input silently saves `0%`. When an invalid value (such as `150` or `12.5`) is entered, `savePct` throws a plain `Error("Enter a whole number from 0 to 100.")` with no `code`, which `catalogue.js:416` passes through `api.messageFor(error)`, replacing the validation text with `"Something went wrong. Try again."`.
- Verify: Reject blank input strings in `public/stocktake/high-to.js:108` and preserve client-side validation messages in `public/stocktake/catalogue.js:416`. Add a regression test in `src/features/stocktake/browser-item-editor.test.ts`. Run V1, V2.
- Fix: `savePct` now trims the input and rejects a blank string before `Number("")` can become `0`, so clearing the field no longer saves 0%. `catalogue.js` keeps a client-side validation message (an error without a `code`) instead of replacing it with the generic failure text. Added a regression test that rejects a blank percentage without a request and asserts the `150` validation message stays on screen. Checked with `pnpm typecheck`, `pnpm test:unit` (851 passed) and `git diff --check`.
- Commit: 6309d13
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-012: Access decision 0012 misstates GET /today roles, and shell navigation uses placeholder icons for Count and Orders
- Status: closed
- Severity: low
- Task: T32, T05
- Requirement: FR-02, NFR-05
- Where: docs/decisions/0012-stocktake-access.md:27, public/shell.js:54,61,62,66
- Problem: `docs/decisions/0012-stocktake-access.md:27` lists `"Read Today, counts and count history"` as `yes` for Admin, Storekeeper, and Purchasing, whereas `GET /api/stocktake/today` is Storekeeper-only (`system-design.md` §7, `contracts.md` §3.2, `count-routes.ts:34`). Also, `public/shell.js:54,61,62,66` uses `"building"` for Orders and `"check"` for Count instead of the checklist and shopping-basket icons specified in `system-design.md` §11 (`line 357`) and `plan.md` §6 (`line 252`).
- Verify: Separate `"Read Today"` (Storekeeper only) from `"Read counts and count history"` (all three Stocktake roles) in `docs/decisions/0012-stocktake-access.md:27`, and add checklist and basket icons in `public/shell.js`. Run V1, V2, V7.
- Fix: Split the access table row into `Read Today` (Storekeeper only, matching `GET /api/stocktake/today` in `count-routes.ts`) and `Read counts and count history` (all three Stocktake roles). Added `checklist` and `basket` icons to `public/shell.js` and used them for Count and Orders in the Stocktake, Storekeeper and Purchasing navigation. Added a shared-shell test that asserts the Count and Orders nav links render those icons. Checked with `pnpm typecheck`, `pnpm test:unit` (852 passed) and `git diff --check` (V7).
- Commit: 153ad1a
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.

### R-013: release.md Preview purge step points to scripts/enable-stocktake-purge.sql, which hardcodes the Production URL and Vault secret
- Status: closed
- Severity: low
- Task: T32, T14
- Requirement: FR-36, AC-27 (ST-45)
- Where: docs/features/stocktake/release.md:82-91,119, scripts/enable-stocktake-purge.sql:24-45
- Problem: `release.md` §6 ("Preview", step 7) instructs enabling the hourly purge schedule in Preview via §5 (`scripts/enable-stocktake-purge.sql`), but `scripts/enable-stocktake-purge.sql:24,32,35` hardcodes `staycrew_production_cron_secret` and `https://staycrew-v2.vercel.app/api/internal/stocktake/purge` (Production). Running that file verbatim against a Preview database would post Preview cron requests to Production (`ST-45`).
- Verify: Clarify in `docs/features/stocktake/release.md` §5–§6 and `scripts/enable-stocktake-purge.sql` that the checked-in SQL targets Production and document the Preview URL, Vault secret, and Preview deployment-protection substitution required for the Preview rehearsal before Production enablement. Run V7.
- Fix: Added a Production-target note to `release.md` §5 with a substitution table (Preview deployment URL, Preview-only Vault secret name, `cookie` header carrying the Preview deployment-protection `_vercel_jwt`), the matching `CRON_SECRET` requirement, and a reminder to remove the Preview job after the rehearsal. Rewrote §6 Preview step 7 to use those substitutions instead of the checked-in Production values. Added the same Production-target warning and substitution list to the header comment of `scripts/enable-stocktake-purge.sql`. Docs only, no code change. Checked with `git diff --check` (V7), `pnpm typecheck` and `pnpm test:unit` (852 passed).
- Commit: 70cf077
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) Stage 6 PASS on 981917b.


### R-014: S7, S8, and S10 omit the item photo placeholder when image_id is null
- Status: closed
- Severity: medium
- Task: T24, T25
- Requirement: FR-43
- Where: public/stocktake/purchasing.js:99-112, public/stocktake/request-view.js:43-57
- Problem: Stage 5 replaced `C.itemIdentity(...)` on S7/S8 (`purchasing.js`) and S10 (`request-view.js`) with local `lineIdentityHtml` helpers that omitted the shared `.st-photo.st-photo-empty` placeholder whenever `line.image_id` was `null`.
- Verify: Restore the shared photo placeholder (`aria-label="No photo"`) via `C.itemIdentity(...)` in `purchasing.js` and `request-view.js`, add unit assertions in `browser-purchasing.test.ts` and `browser-orders.test.ts`, and run V1, V2, V6.
- Fix: Delegated `lineIdentityHtml` in `public/stocktake/purchasing.js` and `public/stocktake/request-view.js` to `C.itemIdentity(...)` (preserving `No price`, `High TO`, and `Weekend cover` labels), added FR-43 photo/placeholder unit assertions in `browser-purchasing.test.ts` and `browser-orders.test.ts`, and verified V1, V2, V3, V4, V6, V7.
- Commit: fc135d0
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) PASS on fc135d0.

### R-015: S6 Orders desktop table hides rejected request reasons at >= 900px
- Status: closed
- Severity: low
- Task: T24
- Requirement: FR-24, FR-31, AC-14
- Where: public/stocktake/orders.css:311-312
- Problem: Inside `@media (min-width: 900px)`, `.st-request-sub, .st-request-reject { display: none; }` hid rejected reasons on 1440 px desktop even though `reject_reason` has no separate desktop table column.
- Verify: Remove `.st-request-reject` from the `display: none` selector at `public/stocktake/orders.css:312` and run V2 and V6.
- Fix: Removed `.st-request-reject` from the desktop `display: none` rule in `public/stocktake/orders.css:311`, keeping rejected reasons visible on both 1440 px desktop and 390 px mobile. Checked with V1, V2, V3, V4, V6, V7.
- Commit: fc135d0
- Review: 14 Dec 2026 — Verified closed by @reviewer (Carbon) PASS on fc135d0.
