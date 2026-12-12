# Stocktake: implementation plan

**Status:** Superseded by plan.md, written by Astra at the owner's request. Kept as a record
**Date:** 12 December 2026
**Inputs:** [PRD.md](PRD.md), [system-design.md](system-design.md), [mockups/](mockups/README.md)

Read the PRD for what each FR and AC means, and the system design for the rules. This plan says in what order to build, which files change, and how to prove each part works. If they disagree, the PRD wins, then the system design, then this plan. The mockups show layout; where their sample data differs from the PRD, follow the PRD.

## 1. Goal and scope

Build the first version of Stocktake in StayCrew: Catalogue, scheduled counts with photos, order requests, approval, deliveries, two new roles, and removal of the old Stocktake tables.

Not in this plan: Slack actions, Expenses, sending orders to suppliers, CSV upload in the app, and everything else in PRD section 14.

**This plan does not authorize** merging, deploying, changing the Production database, or creating hosted storage. Section 8 lists the steps the owner must approve one at a time.

## 2. Baseline and rules for every task

- **Branch:** start a worktree from `refactor/feature-structure` (commit `b971f5d`), which introduces `src/features/`. It is not merged into `main` yet. Merge it first, or base the Stocktake pull request on it.
- **Keep unrelated changes out.** `docs/technical-overview.md` has an uncommitted edit that does not belong to this work.
- **Stack:** Node 24, TypeScript with `.ts` imports, Fastify, `pg`, Zod, static HTML with plain JavaScript. Add no new packages.
- **PostgreSQL only.** Use `db.query` with `$1` parameters and `staycrew.`-qualified names. Do not use `db.prepare` for Stocktake tables and do not add Stocktake to `src/db/schema.ts`.
- **Business rules live in operations, not in routes or pages.** A page shows numbers the server sends.
- **Every business change** runs in `db.transaction`, adds a `stocktake_events` row in that transaction, and calls `audit()` after it commits. The photo clean-up is the exception: it writes one audit line per run with actor and source `system`, so add `system` to `Via` in `src/audit.ts`.
- Write the failing test first. A task is done when its checks pass and the existing tests still pass.
- Never put phone numbers, purchase prices from the client's CSV, keys or real supplier emails in code, tests or fixtures. Use invented values.

### Commands

| Command | Use |
| --- | --- |
| `pnpm typecheck` | After every change |
| `pnpm test:unit` | Pure rules, guards and page logic. No database |
| `pnpm check:postgres` | Migrations, operations, concurrency and HTTP. Needs Docker Desktop |
| `pnpm check` | Type check, unit tests and the SQLite HTTP contracts. Start the app first with `SEED_ADMIN_USERNAME` and `SEED_ADMIN_PASSWORD` set |

## 3. Files

### New

```text
src/features/stocktake/
  types.ts           Zod input schemas, JSON response types, constants (areas, frequencies)
  errors.ts          StocktakeError { status, code, message, details }
  actor.ts           Actor type; loads the current role from the database
  events.ts          Writes stocktake_events
  schedule.ts        Pure date rules
  calculation.ts     Pure order rules
  catalogue.ts       Items, suppliers, categories, High TO
  accounts.ts        Storekeeper and Purchasing accounts
  counts.ts          Start, read, save, confirm, add, photos, submit
  requests.ts        Rebuild, approve, reject, adjust, receive, read
  images.ts          Image checks, ImageStore interface, Supabase and in-memory stores
  routes.ts          Fastify plugin
  *.test.ts          Unit tests beside each pure module
scripts/import-stock-catalogue.ts
scripts/dev-stocktake.ts
scripts/enable-stocktake-purge.sql
integration/postgres/helpers.ts
integration/postgres/stocktake.test.ts
spec/stocktake.test.ts
supabase/migrations/20261212120000_drop_old_stocktake.sql
supabase/migrations/20261212120100_stocktake.sql
public/stocktake.css, public/stocktake.js
public/stock-count.html, public/stock-orders.html, public/stock-history.html,
public/stock-catalogue.html, public/stock-accounts.html
docs/decisions/0012-stocktake-roles-and-storage.md
```

### Shared files, changed only in the task named

| File | Task |
| --- | --- |
| `src/db/types.ts`, `src/auth/session.ts`, `src/auth/guards.ts`, `src/build-app.ts` | T01 (`build-app.ts` again in T05) |
| `src/assistant/routes.ts`, `src/assistant/tools/context.ts`, `src/features/preferred-property/routes.ts` | T01 |
| `public/index.html`, `home.html`, `admin.html`, `cleaner.html`, `cleaners.html`, `properties.html`, `reviews.html` | T02 |
| `public/shell.js` | T02 for roles, T13 for navigation |
| `scripts/test-postgres.ts` | T05 |
| `integration/postgres/migration.test.ts` | T03 |
| `src/slack/routes.ts` | T08, to share the scheduler check |
| `src/slack/worker.ts`, `src/realtime/broadcast.ts`, `src/features/preferred-property/admin-routes.ts` | T01 |
| `src/audit.ts` | T05 |
| `README.md`, `docs/features/README.md`, `docs/guides/postgresql.md`, `docs/decisions/0002-access-control.md` | T19 |

## 4. Epic A: foundation

### T01. Roles and session

**Depends on:** nothing. **Covers:** FR-01, FR-02.

1. `Role` becomes `"admin" | "cleaner" | "storekeeper" | "purchasing"`. Session verification accepts exactly these four.
2. `requireRole(...roles)` accepts one or more roles. Existing calls keep working. When it refuses, `roleRefused` records the required roles for the audit line.
3. Before any role check, an `onRequest` hook loads the signed-in user's current role from the database for `/api` requests. A deleted user gets 401 and a cleared cookie. A changed role applies at once. Guards use this resolved session, never the cookie's role.
4. Add `GET /api/session`, returning `{ user_id, username, role }`.
5. Restrict `/api/me`, `/api/picks`, `/api/leaderboard`, `GET /api/properties`, and the Assistant chat and sources routes to `admin` and `cleaner`. `GET /api/assistant/usage` and the property management routes stay Admin-only. Keep `/api/me` returning 404 for an Admin, because existing tests rely on it.
6. The `/ws` listener runs outside Fastify's error handling, and a badly encoded cookie makes `decodeURIComponent` throw there today, which can stop the server. Make `readSessionCookie` treat such a cookie as no session. Catch a failed user lookup in the listener and close the socket without upgrading. The `/ws` upgrade looks up the current user in the same way, and refuses the two new roles and deleted users. `registerClient` also records the user's ID, and deleting a Cleaner closes their sockets in that process. The app has no way to change an existing user's role; if someone edits a role directly in the database, restart the app to close open sockets. Events can contain a property ID, which every Cleaner may already see. No page uses `/ws` today; pages poll the role-checked routes. Its events are about properties and ranks.
7. The Slack worker checks that the member is still linked and is still a `cleaner` before running the Assistant, and again before sending any reply, including one saved from an earlier attempt. Otherwise it drops the saved reply and sends the existing "not linked" message.
8. Keep the Assistant's own role type as `"admin" | "cleaner"`, narrowed after the guard. Do not add empty tool lists for the new roles.

**Done when:** unit tests cover all four roles in guards and session verification, an unknown role in a signed cookie is rejected, and the new roles get 403 from each route in step 5. A Cleaner still gets 403 from Assistant usage. A cookie that was valid before its user was deleted or changed role is tested on HTTP and `/ws`. After a badly encoded cookie and after a failed database lookup, the socket closes and the server still answers HTTP. A queued Slack job for a user who is no longer a Cleaner runs no Assistant tools, a saved reply is not sent after the user loses access, and deleting a Cleaner closes an open socket.

### T02. Page role detection

**Depends on:** T01. **Covers:** FR-02, SA-02.

Every page treats a 404 from `/api/me` as "Admin". Add one helper in `shell.js` that calls `/api/session`, and use it on the seven pages listed in section 3.

Four pages also set `data-role="admin"` in their HTML, and `cleaner.html` sets its own role, so the menu appears before the role is known. Change all of them to start with no menu and no page content, and show both only after the role passes.

| Role | After sign-in | Opening a page for another role |
| --- | --- | --- |
| Admin, Cleaner | `/home.html`, as today | As today |
| Storekeeper | `/stock-count.html` | Sent to their first page |
| Purchasing | `/stock-orders.html` | Sent to their first page |

`setUser` shows the right role name for all four. Remove comments that describe the old 404 rule.

**Done when:** a jsdom test opens a real Admin page with a delayed session reply, as each new role, and proves the Admin menu and content never appear, and the existing Admin and Cleaner pages behave as before.

### T03. Migrations

**Depends on:** nothing. **Covers:** PRD section 15, SA-17.

1. `20261212120000_drop_old_stocktake.sql` drops the nine tables in system design section 9, in that order, with `drop table if exists` and **no `cascade`**.
2. `20261212120100_stocktake.sql` replaces the `users.role` check with the four roles and creates the ten tables in system design section 5. Look up the constraint's real name in the catalogue rather than assuming it.
3. Follow the existing migration pattern for identity keys, grants, row-level security, the `backend_only` policy, and revoking `anon`, `authenticated` and `service_role`, including on sequences.
4. Constraints to include:
   - one open count: unique index on a constant where `status = 'open'`;
   - one pending request per supplier: unique index on `coalesce(supplier_id, 0)` where `status = 'pending'`;
   - `po_number` unique, and null exactly when `supplier_id` is null;
   - PAR 0 to 99,999, percentages 0 to 100, other quantities 0 to 2,000,000,000, and `confirmed <= requested`. The API limits typed quantities to 999,999;
   - one regular count per date that is not discarded;
   - at least one order day per supplier, each from 1 to 7, with no repeats;
   - `actor_id` is null only when `via` is `system`;
   - count line revisions default to a sequence;
   - unique item name, ignoring case and outer spaces, among active items;
   - each image row has exactly the references its `kind` needs.
5. PO numbers and line revisions each have their own sequence.
6. For `stocktake_events`, grant only `select` and `insert`.
7. Do not insert a `stocktake_settings` row. Code treats a missing row as "High TO off" and writes with an upsert. The test runner truncates `users` with `cascade`, which would remove a seeded row.

**Tests:** `migration.test.ts` runs every migration on a shared database and creates cluster-wide roles without checking whether they exist. Move role creation and migration into `integration/postgres/helpers.ts`, create each role only if it is missing, and use the helper from both files. Stocktake tests get a separate database on the same server. The original database stays available for the HTTP run that follows.

`migration.test.ts` also expects exactly 18 tables. Dropping nine and adding ten makes 19. Update that number and keep the check that every table has row-level security.

**Done when:** tests prove that:
- migrations succeed when the old tables exist and contain rows, and when they were never created;
- a foreign key from an unrelated table to an old table makes the drop fail and leaves everything in place;
- only the nine tables disappear;
- the runtime role cannot update or delete events, or read the tables as `anon`;
- every constraint in step 4 rejects a bad row.

## 5. Epic B: operations and API

### T04. Date and order rules

**Depends on:** nothing. **Covers:** FR-08 to FR-10, FR-12, FR-33, FR-37, AC-05, AC-06, AC-17, AC-24.

Pure functions with no database, clock or environment access. Pass dates as `YYYY-MM-DD` and the time zone as an argument.

- `localDate(instant, timeZone)`
- `latestScheduledDate(frequency, date)`
- `isDue({ frequency, lastCountedDate, followUp, date, orderDays })`
- `isOrderDay(orderDays, date)` and `nextOrderDay(orderDays, date)`
- `coverPercent(supplier, date)`
- `effectivePar(par, highToPct, coverPct)`, using integer arithmetic
- `shortage({ effectivePar, shelf, storage, incoming })`

**Done when:** table tests cover all six PRD examples, an item at 0%, a missing PAR, a first Monday that falls on the 1st and on the 7th, a year boundary, and both Sydney daylight-saving changes. Over synthetic items with 25 daily, 37 twice weekly, 26 weekly and 144 monthly, the due counts are 25, 62, 88 and 232.

### T05. Feature shell

**Depends on:** T01, T03. **Covers:** FR-32, NFR-04.

1. Add types, errors, actor and events. An actor is `{ userId, via }`, and its role is always read from the database, so an old cookie cannot keep old permissions.
2. Each exported operation takes `(db, actor, input)`, checks the role, and throws `StocktakeError`.
3. `routes.ts` registers under `/api/stocktake`, turns Zod failures into `invalid_input` and `StocktakeError` into its status, and never returns database error text.
4. Without PostgreSQL, every Stocktake route returns 503 `stocktake_unavailable`, after the normal sign-in and role checks.
5. Register the plugin in `build-app.ts`. Pass in the clock and image store so tests can replace them.
6. `scripts/test-postgres.ts` sets `STOCKTAKE_IMAGE_STUB=1` for the HTTP run.

7. Add the shared lock helper. Every write listed in system design section 6, "Concurrent changes", takes it first and then rechecks state. Use one named constant, and do not reuse `(8020, 1)`, which account setup already uses.

**Done when:** one sample operation returns the same JSON through HTTP and when called directly, and its error cases match system design section 7.

### T06. Catalogue and accounts

**Depends on:** T05. **Covers:** FR-01, FR-03 to FR-05, FR-07 to FR-09, FR-34, FR-38, FR-40.

- Items, suppliers and categories can be added and edited. There are no delete routes.
- Items have `high_to_pct`, 15 for new items. `PUT /settings/high-to` sets `high_to_since` when switching on and clears it when switching off. Repeating the same state changes nothing.
- `GET /catalogue` returns items, suppliers, categories, the High TO state and the three missing-data counts.
- A supplier needs at least one order day. An empty or repeated list returns `invalid_input`.
- An item with a pending line is marked for follow-up whenever its effective supplier changes: by assignment, or by deactivating or reactivating the supplier.
- Deactivating an item removes its line from the open count. An item with an inactive supplier is treated as having no supplier.
- Creating an account accepts only `storekeeper` or `purchasing`, reuses `hashPassword`, and returns `name_taken` for a used username. Never log the password.
- Events record old and new values for changed fields only.

**Done when:** tests cover each rule, and a non-Admin gets 403 on every route.

### T07. Catalogue import

**Depends on:** T03, T04. **Covers:** FR-06, AC-02, SA-03.

`node scripts/import-stock-catalogue.ts --items <path> --suppliers <path>` follows system design section 9.

- Read the connection from `IMPORT_DATABASE_URL`, like the existing import script.
- Parse quoted fields, quotes inside fields and line breaks inside fields. The client's file contains all three.
- `--dry-run` checks and reports without writing. Report totals, and print row numbers rather than prices for errors.
- Refuse unknown suppliers, categories left blank, duplicate keys and invalid numbers before writing anything.

**Done when:** synthetic CSV tests cover parsing, refusal, a second run, and an Admin edit that survives it. A local dry run on the client's files reports 232 items, 30 suppliers, 22 without a supplier, 12 without a PAR and 86 without a price. Do not commit that output.

### T08. Images

**Depends on:** T05. **Covers:** FR-30, FR-36, FR-43, SA-13.

1. `ImageStore` has `put`, `get` and `remove`. The Supabase version calls the Storage REST API with `fetch`, a timeout, and the server key. The in-memory version works only when `STOCKTAKE_IMAGE_STUB=1`, and startup fails if that is set while `VERCEL=1`.
2. Accept only raw `image/jpeg` bodies, inside this plugin only, up to 4 MB. The browser converts every photo to JPEG first. Walk the JPEG segments: require a start marker, valid segment lengths, a frame with non-zero width and height, scan data, and an end marker. This refuses cut-off files without adding a package.
3. Follow the record, store, attach order in system design section 8. Rechecks before attaching: the count is open; the item exists; or, for evidence, the line belongs to that request, the image belongs to that line and person, and the adjustment succeeds. An image can be attached only once, and only if it is stored, under 24 hours old and not deleted.
4. Item photos are a single image of at most 640 px. Replacing one attaches the new photo, updates the item and marks the old photo deleted in one transaction.
5. Serve with the headers in system design section 8 and `x-content-type-options: nosniff`.
6. Removing a photo, and the clean-up job, set `deleted_at` under the lock, then deletes the file, then sets `purged_at`.
7. Refuse to serve a count photo older than 90 days, whether or not its file has been deleted.
8. `POST /api/internal/stocktake/purge` removes files for expired, removed and never-attached photos, at most 100 per call, and reports how many are left. A file already missing from storage counts as deleted. It uses the signed scheduler check in `src/slack/routes.ts`, moved to a shared module and bound to this path. Add `scripts/enable-stocktake-purge.sql` for an hourly schedule, which clears up to 2,400 files a day; running it is a release step.

**Done when:** tests cover type and size refusal, a renamed non-image, a JPEG cut off part-way, access for each role and clean-up after a failed save. With a fixed clock and no new counts, an expired photo is refused at once, the purge deletes its file, and a failed deletion is retried. A backlog of 250 clears in three runs. A run that stops after deleting a file but before recording it succeeds next time. An upload that stops before attaching is never shown and is cleaned up after 24 hours. An unsigned purge call is refused. After signing out, or switching to a Cleaner, the same item photo URL is refused. After a photo is replaced, its old URL is refused and its file is cleaned up.

### T09. Counts

**Depends on:** T04, T06, T08. **Covers:** FR-12 to FR-18, FR-36, FR-41, FR-42, FR-44.

- **Start:** returns the open count if there is one. It is a correction, which starts empty, only if the date already has a submitted regular count. A regular count gets lines for due items, fixed at that moment, and fills each from its last submitted line plus later deliveries (system design, Prefill). All lines start unconfirmed.
- **Discard:** as in system design section 6. Photos of a discarded count are removed.
- **Save and confirm:** both need the line's current `revision`, otherwise they return `line_changed`. Saving both quantities confirms a line. Confirming without both returns `invalid_input`.
- **Add:** adds an active item that is not in the count. Adding it twice changes nothing.
- **Read:** each line has the preview fields, taken from the T04 functions, and a result of `ok`, `order` or `no_supplier`. An item without a PAR has result `ok` and a separate `no_par: true`, shown as a "No PAR" note beside it.
- **Photos:** one or more per area while the count is open.
- **Today:** due number, order day, next order day, High TO state, the open count if any, and orders still incoming.

**Done when:** tests cover prefill with and without a delivery since the last count, a first-ever count, an unconfirmed line, two people starting together, an added item, and an unfinished count from yesterday that keeps its date. They also cover a correction after the regular count, including one started after a Short or a rejection, and a save with an old revision. After an abandoned correction is discarded, or the last line of a regular count is deactivated, the next day's count can start. After a regular count is discarded, another count on the same date is regular and needs all nine photos. An item that is deactivated, receives a delivery, and is added again refuses a save made for its first line.

### T10. Submit a count

**Depends on:** T09. **Covers:** FR-16, FR-19 to FR-23, FR-37, FR-39, FR-41, FR-46.

Implement system design section 6, "Submitting a count", in one transaction under the shared lock.

Build the new requests with a pure function, `rebuildRequests`. Its input is the counted lines with each item's current supplier, the pending requests, supplier order days and the count date, all read under the lock. Its output is the requests to replace and the requests to create. Test that function thoroughly before writing the SQL around it.

**Done when:** tests cover AC-08, AC-09, AC-13, AC-21, AC-23 to AC-27 and AC-32, and also:
- a monthly item added on a Tuesday with a shortage is due on Thursday;
- after the Admin assigns a supplier to a "No supplier" item, the item is due on that supplier's next order day even when nothing else is, joins its request, and leaves no empty request behind;
- an item counted while its supplier was inactive is due on that supplier's next order day after reactivation;
- a "No supplier" item assigned to a supplier ordered only on Fridays keeps its line through Thursday's count, then moves on Friday;
- a Monday count submitted on Wednesday, after an item in it was given a supplier that morning, keeps the item's old line, and Thursday's count orders it;
- removing an area's only photo, or letting it expire before submission, makes that area missing again;
- a submission that arrives after the count was discarded is refused and changes no request;
- an item whose supplier changed is never on two pending requests. Include a Monday request for supplier A, then a Tuesday count after the item moves to a supplier ordered daily, both with a shortage and with none;
- a carried line still shows the stock, PAR and percentages from its original count after the Catalogue changes;
- a correction with no items is refused, and a correction never changes a request because of an item that is not in it, even when another item has moved to a supplier that orders that day;
- PAR 99,999 with both increases at 100% can be submitted, approved and received;
- an item that is no longer short disappears from its pending request;
- submitting twice, and losing the first reply, returns one set of requests. The second reply is identical even if the Admin changed suppliers or order days in between;
- a failure part-way leaves the count open and all requests unchanged.

### T11. Decide and receive

**Depends on:** T10. **Covers:** FR-24 to FR-31.

Implement approve, reject, adjust, evidence and receive as described in system design section 6, all under the same lock.

- Approving a replaced request returns `request_replaced` with the newest request for that supplier, or null if there is none.
- Approving or rejecting a decided request returns `already_decided` with who decided it.
- Adjusting and receiving need an incoming request and an unfinished line.
- Receiving accepts several lines at once, and either all or none are saved.
- Receiving during an open count updates that line, raises its revision and clears its confirmation.
- Evidence is shown only with the adjustment it supports, including one that lowers a line to 0.
- Adjusting can only lower the expected quantity. The form says it cannot be undone, and the next count corrects a mistake.
- Dropped, rejected, reduced and Short items are marked for follow-up.

**Done when:** tests cover AC-10 to AC-12, AC-14, AC-15, AC-18 to AC-20 and AC-22, a delivery larger than expected, a line confirmed as 0, adjusting or receiving a pending request or a dropped or finished line, a receipt that mixes a valid line with a dropped one and must change nothing, evidence sent with the wrong request or line, evidence from a failed adjustment, evidence that is expired, never stored or already used, an adjustment racing the clean-up job, and a delivery during an open count that does not cause a double order, including when an older save arrives afterwards. Lower 10 to 8, approve the reordered 2, then prove that raising the first order back to 10 is refused.

### T12. Concurrency and HTTP contract

**Depends on:** T11. **Covers:** SA-01, SA-10, SA-14, NFR-03.

- Using two connections, run these together many times: submit and approve, approve and approve, adjust and receive, receive and submit, start and start, start and receive, and submit with save, photo removal and item deactivation. After each, check that every item has one pending line at most and that incoming equals the sum of its open lines.
- `spec/stocktake.test.ts` calls every route signed out and as all four roles, and compares the result with a table copied from system design section 4. SQLite cannot hold the two new roles, so there it checks only 401 signed out, 403 for a Cleaner, and 503 for an Admin on an Admin route.
- Check that each change writes exactly one event, and that refused and repeated actions write none.

## 6. Epic C: pages

All pages follow the mockups at 390 px and 1440 px, use `shell.js` and the tokens in `style.css`, and have no ambient animation. Escape every value that comes from the database.

### T13. Shared page code

**Depends on:** T02, T05.

- Navigation, with the checklist and basket icons:

| Role | Menu |
| --- | --- |
| Storekeeper | Count, Orders, History |
| Purchasing | Orders, History |
| Admin | Existing menu, then Stocktake: Orders, History, Catalogue, Accounts |

  The mockups show the Admin menu with only the four Stocktake pages. Keep the existing Admin pages too, otherwise the Admin cannot reach them. On a phone, nine items do not fit in the tab bar, so it scrolls sideways with the current item in view.
- `stocktake.js`: fetch helper that understands the error format, badges, item photo with "No photo", image resizing, and confirmation dialogs with focus handling.
- `stocktake.css`: only styles the existing sheet lacks.

### T14. Count (S1 to S5)

**Depends on:** T09, T10, T13. **Covers:** FR-11, FR-14 to FR-17, FR-35, FR-36, FR-42, FR-44, FR-45, NFR-01, NFR-02.

- Save 500 ms after typing stops, and at once on Previous, Next or Confirm. Send one save at a time per item, and never let an older reply overwrite a newer entry. Send the line's revision each time. On `line_changed`, keep what the person typed, show it beside the current value, and ask for a fresh check.
- Keep unsaved entries in `localStorage` by user, count and item, with the revision each was typed against. After a reload, never pair an old entry with a newer revision. Remove each one after it is saved. Show "Not saved" and retry when the connection returns. Review count is unavailable until everything is saved.
- The page may work out the preview while typing, but replaces it with the server's values after each save.
- All items, search and the Not counted filter work on both layouts.
- A correction, or a regular count with no items, has a secondary "Discard count" button that asks for confirmation. The mockups do not show it.
- After submission, show S5.

### T15. Orders (S6 to S10)

**Depends on:** T11, T13. **Covers:** FR-17, FR-23, FR-24, FR-28 to FR-31, FR-46.

Show only the actions the signed-in role has. Refresh when the page regains focus and every 30 seconds while visible, but never while a form has unsaved input. When an approval is refused as replaced, show the S7 banner with a link to the newest request. Receiving shows any Short for confirmation before saving.

### T16. Catalogue and accounts (S11 to S14, S16)

**Depends on:** T06, T08, T13. **Covers:** FR-01, FR-03 to FR-05, FR-07 to FR-09, FR-34, FR-38, FR-40, FR-43.

S13 has one switch and a searchable list of items with a percentage each. Edit item also has that percentage, the count frequency and the photo.

### T17. History (S15)

**Depends on:** T09, T13. **Covers:** FR-18, AC-21, AC-27.

List past counts, newest first, 30 per page. The detail shows quantities, photos by area, and "Photo deleted after 90 days" where it applies.

**Checks for T13 to T17:** jsdom tests for role navigation, unsaved entries, an offline entry followed by a delivery and a reload, out-of-order replies, escaping of item names, and disabled buttons. Then the visual and keyboard checks in T18.

## 7. Epic D: verify and release

### T18. Local run and visual check

**Depends on:** T14 to T17. **Covers:** SA-15, NFR-01, NFR-05.

1. `scripts/dev-stocktake.ts` starts a disposable PostgreSQL container, applies migrations, loads invented data for 232 items, creates one account per role with passwords printed once, and starts the app with the image stub. Reuse `scripts/postgres-test-server.ts`.
2. Take a screenshot of each mockup screen at 390 px and 1440 px and compare it with the PNG of the same name. Save them in `mockups/verification/`.
3. Walk through this day by hand: start, confirm, go offline, reconnect, take nine photos, submit, approve with one drop, lower one quantity, receive one item Short, then start the next count.
4. Complete a full 232-item count at 390 px, and one count using only the keyboard. Check contrast, labels, focus, and 44 px touch targets.

The mockups do not show loading states or an empty history. Use the existing app's pattern for both.

### T19. Documentation

**Depends on:** T18. Record the new roles, PostgreSQL-only support and image storage in decision 0012, and mark the "No finer roles" part of 0002 as superseded. Replace the sentence in the PostgreSQL guide that says the old Stocktake tables are kept. Update the README and feature index, and describe the new settings without their values.

### T20. Final review

Opus reviews the full diff against the PRD, system design and this plan. Codex separately inspects it in a fresh session. Fix or answer every finding before release.

## 8. Release steps that need the owner's approval

Nothing here runs as part of the build. Ask before each step.

1. **Check the old tables in Production:** which of the nine exist and how many rows each has. Show the owner the result.
2. Make a private export of the `staycrew` schema and prove it can be restored.
3. Create the private storage bucket and add the three settings to the hosting environment. Confirm the storage allowance and that uploads work with the project's type of server key.
4. Run the two migrations in the Preview project, then run the HTTP checks there. Schedule a temporary clean-up job with one invented expired photo, confirm that the signed request arrives and the file is deleted, then remove the job. Follow `scripts/stage3-preview/scheduler-probe.sql`.
5. Apply the migrations to Production. **This permanently deletes the old Stocktake data.**
6. Deploy the app, and check that Admin and Cleaner pages still work.
7. Import the Catalogue: dry run, then real run.
8. Create one Storekeeper and one Purchasing account, and run a small trial count.
9. Schedule the hourly photo clean-up with `scripts/enable-stocktake-purge.sql`, and check one run.

**If something goes wrong:** the previous app version works with the new database, so roll back the app first. Leave the new tables in place. Old Stocktake data can come back only from the export in step 2.

**The owner must decide these before launch**, and the answers go in the PRD:

- whether the count units are right for items sold in packs;
- whether 10% weekend cover is the right starting value for linen.

The 22 items without a supplier and the 12 without a PAR can be completed after launch, but they are not ordered until then.

## 9. Order of work

| Step | Tasks | Can run together |
| --- | --- | --- |
| 1 | T01, T03, T04 | Yes, in separate worktrees. They share no files |
| 2 | T02, T05 | Yes |
| 3 | T06, T08, T13 | T06 and T08 both add to `routes.ts`, so do them in turn. T13 can run beside them |
| 4 | T07, T09 | Yes |
| 5 | T10, T16 | Yes |
| 6 | T11, T14, T17 | Yes |
| 7 | T12, T15 | Yes |
| 8 | T18, T19, T20 | In order |

Only one person or agent at a time changes the migrations, `routes.ts`, `types.ts`, `shell.js` or `stocktake.css`. Until the migrations have been applied to a hosted database, change the two new files directly instead of adding a third.

## 10. Requirements covered

| Task | Requirements |
| --- | --- |
| T01, T02 | FR-01, FR-02 |
| T03 | PRD section 15 |
| T04 | FR-08 to FR-10, FR-12, FR-13, FR-33, FR-37 |
| T05, T12 | FR-32, NFR-03, NFR-04 |
| T06, T16 | FR-01, FR-03 to FR-05, FR-07 to FR-09, FR-34, FR-38, FR-40, FR-43 |
| T07 | FR-06 |
| T08 | FR-30, FR-36, FR-43 |
| T09, T14 | FR-11 to FR-18, FR-35, FR-36, FR-41, FR-42, FR-44, FR-45, NFR-01, NFR-02 |
| T10 | FR-16, FR-19 to FR-23, FR-37, FR-39, FR-41, FR-46 |
| T11, T15 | FR-17, FR-23 to FR-31, FR-46 |
| T17 | FR-18 |
| T13 to T18 | NFR-01, NFR-02, NFR-05, NFR-06 |

## 11. Assumptions and risks

| Item | Handling |
| --- | --- |
| The feature branch this builds on is not merged | Merge it first, or stack the pull request |
| A server storage key can reach all storage in the project | Keep it only in hosting settings. It has no access to the `staycrew` schema, and T03 tests that |
| High TO stays on after a busy period | Shown on count, order and Catalogue pages with its start date |
| Prefilled numbers are confirmed without looking | Each item must be confirmed, the area photos stay required, and events record who confirmed |
| PAR and "To order" are visible while counting, so a counter may aim for a number | Accepted by the client in PRD section 17 |
| A saved Slack reply could reach the wrong person if an Admin links that Slack member to a different Cleaner before a retry. This exists today and is unrelated to Stocktake | Fix separately, by saving the Cleaner's ID with the reply. Not part of this plan |
| PO numbers skip when a count replaces a request | Expected. The replaced request keeps its number |
