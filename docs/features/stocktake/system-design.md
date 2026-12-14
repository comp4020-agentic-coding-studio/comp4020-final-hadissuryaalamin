# Stocktake: system design

**Status:** Mockups built (stage 2), amended after client review on 12 December 2026
**Date:** 12 December 2026
**Requirements:** [PRD.md](PRD.md), approved 12 December 2026

This document defines how Stocktake works inside StayCrew. The PRD is the source of truth for what it must do. Where this design fills a gap, the choice is listed in [section 12](#12-design-decisions-and-assumptions).

## 1. Goal and scope

Stocktake turns a store room count into one order request per supplier, then follows each request through approval and delivery.

The first version covers the Catalogue, scheduled counts with photos, order requests, approval, deliveries, new accounts and removal of the old Stocktake tables. Slack actions, the Expenses feature and automatic supplier orders are out of scope (PRD section 14).

| Role | Main flow |
| --- | --- |
| Storekeeper | Start count, enter shelf and storage, photograph nine areas, submit, record deliveries |
| Purchasing | Review a request, drop items if needed, approve or reject, adjust quantities after the supplier replies |
| Admin | Maintain items, suppliers, High TO and accounts; view everything |

## 2. What exists today

Verified in the repository on 12 December 2026:

- The app is one Fastify server with static HTML pages in `public/`. It runs on Vercel in Sydney with Supabase PostgreSQL. [`build-app.ts`](../../../src/build-app.ts) registers each feature's routes.
- Only `admin` and `cleaner` roles exist. They are fixed in the database constraint, the `Role` type, session verification and the Assistant's tool lists.
- **Pages treat a 404 from `GET /api/me` as "this is an Admin".** A Storekeeper would also get a 404 and be shown the Admin interface. The server would still refuse Admin actions, but this must be fixed before the new roles are used.
- `GET /api/properties` and `GET /api/leaderboard` accept any signed-in user, so the new roles could read them unless restricted.
- Nine tables from the earlier attempt are created by migrations. No current application code uses them. Whether they exist in Production has not been checked.

## 3. Architecture

```mermaid
flowchart LR
    PAGES[Stocktake pages] -->|JSON and images| ROUTES[Stocktake routes]
    ROUTES --> OPS[Stocktake operations]
    SLACK[Slack, next phase] -.-> OPS
    EXP[Expenses, later] -.-> OPS
    OPS --> CALC[Schedule and order rules]
    OPS --> DB[(Supabase PostgreSQL)]
    OPS --> STORE[(Private Supabase Storage bucket)]
```

New code lives in `src/features/stocktake/`:

| Module | Responsibility |
| --- | --- |
| `routes.ts` | HTTP validation, role guards and response codes only |
| `schedule.ts` | Local date, due items, order days and weekend cover. Pure functions |
| `calculation.ts` | Effective PAR and order quantity. Pure functions |
| `catalogue.ts` | Items, suppliers, categories and High TO |
| `counts.ts` | Start, save, photograph and submit counts |
| `requests.ts` | Build, replace, approve, reject, adjust and receive requests |
| `images.ts` | Image checks and the storage interface |
| `types.ts` | Zod schemas and shared JSON types |

Each operation takes the database, its input, and an actor `{ userId, role, via }`. It checks the role itself, so Slack and Expenses can call the same operations later without repeating business rules (FR-32).

**Stocktake requires PostgreSQL.** The app can also run on SQLite for comparison with v1. Without `DATABASE_URL`, Stocktake routes return `503 stocktake_unavailable`. This avoids writing and testing every locking rule twice.

## 4. Access

| Action | Admin | Storekeeper | Purchasing | Cleaner |
| --- | :---: | :---: | :---: | :---: |
| View requests and evidence | Yes | Yes | Yes | No |
| View counts and photos | Yes | Yes | Yes | No |
| View Catalogue | Yes | Through the count | Through requests | No |
| Edit Catalogue and High TO | Yes | No | No | No |
| Start, save, photograph and submit a count | No | Yes | No | No |
| Record a delivery | No | Yes | No | No |
| Approve, drop, reject or adjust | No | No | Yes | No |
| Create Storekeeper and Purchasing accounts | Yes | No | No | No |

Changes to shared code:

1. Add `storekeeper` and `purchasing` to the `Role` type, session verification and the PostgreSQL `users` constraint.
2. Let `requireRole` accept more than one role.
3. Read the user's current role from the database on every `/api` request and `/ws` upgrade, instead of trusting the role in the signed cookie. A deleted user is signed out, and a changed role takes effect at once.
4. Add `GET /api/session`, returning `{ user_id, username, role }`. Every page uses it instead of guessing from `/api/me`.
5. Limit the property, leaderboard and Assistant chat routes to Admins and Cleaners. Assistant usage stays Admin-only. The Assistant has no tools for the new roles in this version.
6. Send Storekeepers to the Count page and Purchasing to the Orders page after sign-in. Navigation shows only the pages their role can use.
7. Record the change in a new access decision that supersedes the "No finer roles" part of decision 0002.

## 5. Data model

All tables are in the private `staycrew` schema, with the same grants, row-level security and Data API revocations as the existing tables. Times are `timestamptz`. Quantities are whole numbers. PAR is at most 99,999. A quantity a person enters is at most 999,999. Calculated and accumulated quantities may be larger, so the database allows up to 2,000,000,000 and every valid calculation can be saved.

| Table | Key fields |
| --- | --- |
| `stocktake_suppliers` | `code` (unique), `name`, `email`, `phone`, `website_url`, `order_days` (ISO weekdays, 1 is Monday), `cover_day` (nullable), `cover_pct`, `active` |
| `stocktake_categories` | `name` (unique) |
| `stocktake_settings` | One row: `high_to_on`, `high_to_since` (nullable), `updated_by`, `updated_at` |
| `stocktake_items` | `import_key` (unique, the CSV `item_id`), `name`, `category_id`, `count_unit`, `par` (nullable), `supplier_id` (nullable), `purchase_price` (nullable), `supplier_reference`, `notes`, `count_frequency`, `high_to_pct` (default 15, 0 to 100), `active`, `follow_up_since` (nullable), `image_id` (nullable, the item photo) |
| `stocktake_counts` | `count_date`, `kind` (`regular`, `correction`), `status` (`open`, `submitted`, `discarded`), `started_by`, `started_at`, `submitted_by`, `submitted_at`, `result` (the JSON returned by submission) |
| `stocktake_count_lines` | `count_id` and `item_id` (primary key), `due_reason`, `shelf`, `storage`, `confirmed`, `revision`, `counted_by`, `counted_at`; on submission also `par`, `high_to_pct`, `cover_pct`, `effective_par`, `incoming`, `shortage` |
| `stocktake_requests` | `po_number` (unique, from a sequence; null for the "No supplier" holding request), `supplier_id` (nullable), `status`, `count_id`, `replaced_by`, `decided_by`, `decided_at`, `reject_reason`, `created_at` |
| `stocktake_request_lines` | `request_id`, `item_id`, `requested`, `confirmed` (nullable), `received` (nullable), `received_by`, `received_at`, `drop_reason` (nullable), plus the item name, unit and price at the time, and the calculation behind the quantity: `source_count_id`, `shelf`, `storage`, `incoming`, `par`, `high_to_pct`, `cover_pct` and `effective_par` |
| `stocktake_images` | `kind` (`count_area`, `order_evidence`, `item_photo`), `count_id` and `area`, or `request_line_id`, or `item_id`, `object_key`, `bytes`, `created_by`, `created_at`, `stored_at` (nullable), `attached_at` (nullable), `event_id` (the adjustment it supports, evidence only), `deleted_at` (nullable), `purged_at` (nullable) |
| `stocktake_events` | `at`, `actor_id` (null only for the system), `via`, `action`, `entity_type`, `entity_id`, `detail` (JSON with old and new values and any reason) |

Database rules:

- Only one count can be open at a time (partial unique index).
- A date has at most one regular count that is not discarded.
- Every supplier has at least one order day.
- A count line's `revision` comes from a database sequence, so a value is never used twice, even if a line is removed and added again.
- Only one request per supplier can be pending, including one for "No supplier" (partial unique index).
- A request line is unique by request and item.
- `confirmed` is between 0 and `requested`.
- Events are append-only for the application role: it can insert and select, but not update or delete.
- Item names are unique among active items, ignoring case.

`stocktake_events` is the permanent record required by NFR-04. The existing `audit()` log line is also written for each change.

## 6. Business rules

### Dates

The server works out the local date using `STOCKTAKE_TIME_ZONE`, set to `Australia/Sydney`. A count keeps the date it was started on, and order days and weekend cover use that date. A Monday count finished on Tuesday morning therefore still creates Monday's requests. The unfinished count must be submitted before a new one starts.

A count is a `correction` only if its date already has a submitted regular count. Otherwise it is `regular`. Discarded counts are ignored.

**Discarding a count:** the Storekeeper can discard an open correction at any time, or an open regular count that has no items left. The count becomes `discarded`, its photos are removed, and nothing else changes. Without this, a forgotten correction would block the next day's count. Other regular counts cannot be discarded.

### Which items are due (FR-12, FR-41)

For each active item, find its latest scheduled date on or before the count date:

| Frequency | Latest scheduled date |
| --- | --- |
| `daily` | The count date |
| `twice_weekly` | The latest Monday or Thursday |
| `weekly` | The latest Monday |
| `monthly` | The latest first Monday of a month |

The item is due if no submitted count has included it since that date. It is also due when `follow_up_since` is set and the count date is an order day for its supplier. These rules have two useful effects:

- A missed item stays due until it is counted.
- The first count after launch includes all 232 items. The 25, 62 and 88-item days apply after that.

The list of due items is fixed when a regular count starts. A correction starts empty and contains only the items the Storekeeper adds. An item marked for follow-up after the regular count is therefore due at the next regular count on an order day, not in a correction. The Storekeeper can add any other active item (FR-42).

### Order quantity (PRD section 7)

```text
effective_par = ceil(par × (100 + high_to_pct + cover_pct) / 100)
shortage      = max(0, effective_par − shelf − storage − incoming)
```

Use integer arithmetic, so rounding is exact. `high_to_pct` is the item's percentage while the single High TO switch is on, and 0 while it is off. An item set to 0% is never raised. `cover_pct` is 0 unless the count date is the supplier's cover day. PAR, percentages and incoming are read when the count is submitted and saved on the count line.

`incoming` for an item is the sum over lines in `incoming` requests that are not dropped or received. Each line contributes `confirmed`, or `requested` if there is no confirmed quantity.

### Submitting a count (FR-16, FR-19, FR-20, FR-22, FR-37)

In one transaction:

1. Lock the count. If it is already submitted, return its saved `result`, unchanged by any later Catalogue edit. If it is discarded, refuse with `count_discarded`. Only an open count continues.
2. Refuse if any line is not confirmed. Also refuse if any of the nine areas lacks a usable photo, unless the count is a correction. A usable photo is stored, attached, not deleted and not expired, the same rule used to show it. Return the missing items and areas. Refuse a count with no lines.
3. Calculate and save every line. If the count date is an order day for the item's supplier, clear `follow_up_since`. If it was set on a later date than the count date, keep it: a Monday count finished on Wednesday cannot answer something that changed on Wednesday. Otherwise keep it if it is set, and set it for every item with a shortage, so the item is due again on the supplier's next order day. Without this, a weekly or monthly item counted late on a Tuesday would wait until its next scheduled count to be ordered.
4. For each supplier whose order day is the count date, build a new request from:
   - new shortages for items in this count; and
   - lines from the pending request for items not in this count, with their original calculation unchanged.

   Remove the old pending line of every counted item being ordered today, **whichever supplier's request it is on**. An item never has more than one pending line. A counted item is not ordered by this count if the count date is not an order day for its current supplier, or if it was marked for follow-up after the count date. It then keeps its old pending line unchanged, even when the request holding it is rebuilt.
5. Carried lines never change supplier. Instead, an item with a pending line, including a "No supplier" line, is marked for follow-up whenever its effective supplier changes. That happens when the Admin assigns or changes its supplier, and when its supplier is deactivated or reactivated. It is then due at the next regular count on an order day for its new supplier. Step 4 removes the old line and orders the fresh shortage from the new supplier. This is how a "No supplier" item joins a real supplier's request.
6. Mark the old pending requests `replaced` and link them to the new ones. If a new request would have no lines, do not create it. Leave a pending request alone if this count adds, removes or recalculates none of its lines. Save the response in `result`, including each shortage's supplier and next order day.

Items without a PAR never create a line. "No supplier" uses Monday and Thursday as its order days. On other days the shortages are saved and shown with the next order day, but no request changes (FR-39).

A request is never edited while pending. It is replaced by a new one, so an old page cannot approve new quantities by accident.

### Request states

Adjusting and receiving need an `incoming` request and a line that is not finished. Both are checked under the shared lock. A receipt with several lines checks them all before saving any.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> replaced: new count
    pending --> rejected: Purchasing rejects
    pending --> incoming: Purchasing approves
    incoming --> received: all lines finished, something arrived
    incoming --> closed: all lines finished, nothing arrived
```

- **Approve:** refuse if the request is no longer pending or has no supplier. Dropped lines need a reason. At least one line must remain, otherwise Purchasing should reject it.
- **Reject:** requires a reason.
- **"No supplier" list:** read-only. It cannot be approved, dropped or rejected, and returns `supplier_required`. The page explains that the Admin must assign a supplier.
- **Adjust (FR-30):** lower `confirmed` on a line not yet received. The new value must be below the current expected quantity and at least 0. It can never be raised again, because a later count may already have reordered the difference. Repeating the same value changes nothing. Requires a reason; an image is optional. Setting 0 closes that line.
- **Receive (FR-28, FR-29):** record the quantity for one or more lines. Each line is received once. `short = max(0, expected − received)`, where expected is `confirmed` or `requested`. Lines without an entry stay incoming. More than expected is accepted, and the extra is added to stock.
- Dropped, rejected, reduced and Short items set `follow_up_since`.
- A line is finished when it is dropped, received or confirmed as 0.

### Current stock

Current stock is the item's last submitted count plus anything received after that count was submitted. It is calculated when needed and not stored separately. The next count always replaces it.

**Delivery during an open count:** if goods arrive for an item in the open count, the server adds the received quantity to that item's storage value, whether or not the line was confirmed. It then raises the line's `revision`, sets the line to not confirmed and asks the Storekeeper to check it. An empty storage value stays empty. Otherwise the new goods would be missing from both stock and incoming, and would be ordered twice.

**Line revisions:** every save and confirm sends the `revision` the Storekeeper saw, and each change to a line raises it. If the line has changed, the server refuses with `line_changed` and returns the current line. A draft kept on the device keeps the revision it was typed against, even after a reload, so it is never sent with a newer one. The page shows both values and asks for a fresh check. Without this, a save that was waiting while offline could overwrite a delivery and cause a double order.

**Prefill (FR-15):** when a count starts, each line is filled from the item's last submitted line. Goods received since that count are added to storage. Every line starts with `confirmed = false` and is marked "From last count". Saving a line with both quantities present, or calling the confirm route, sets `confirmed = true`. Saving with either quantity empty sets it to `false`. An item never counted before starts with empty quantities, and a line cannot be confirmed until both are entered. Because prefilled values are only a starting point, submission checks `confirmed`, never the numbers.

**Count preview (FR-44):** every count line in a response carries `on_hand`, `incoming`, `par`, `effective_par` and `preview_order`, worked out with the same functions as submission. The server recalculates them on each save. The page shows them but never works out an order itself.

**PO numbers (FR-46):** a sequence supplies `po_number` when a request with a supplier is created. The "No supplier" holding request has none, because it is never ordered. Its items are counted again and join a supplier's request after the Admin assigns one. It is displayed as `PO-` followed by four digits. A replaced request keeps its number, so numbers can skip when a newer count replaces a request.

### Concurrent changes

Every write that can affect a count, a request or the order calculation takes the same PostgreSQL advisory transaction lock first, then checks the current state. This covers starting, saving, confirming, adding, photo changes, submitting, approving, rejecting, adjusting, receiving, High TO, and edits to items and suppliers. Image files are uploaded before the lock and attached under it. This keeps incoming quantities consistent, and the volume is low enough that waiting is not noticeable. Repeating an action that already succeeded changes nothing (NFR-03).

## 7. API contracts

All routes start with `/api/stocktake`, use JSON unless stated, and require a session.

| Method and path | Role | Purpose |
| --- | --- | --- |
| `GET /catalogue` | Admin | Items, suppliers, categories and missing-data counts |
| `POST /items`, `PUT /items/:id` | Admin | Add or edit an item, including `active`, `count_frequency` and `high_to_pct` |
| `POST /items/:id/photo`, `DELETE /items/:id/photo` | Admin | Upload, replace or remove an item photo; the image is the request body |
| `POST /suppliers`, `PUT /suppliers/:id` | Admin | Add or edit a supplier, its order days and weekend cover |
| `POST /categories`, `PUT /categories/:id` | Admin | Add or rename a category |
| `PUT /settings/high-to` | Admin | `{ on }`: switch High TO on or off for all items |
| `GET /accounts`, `POST /accounts` | Admin | List or create Storekeeper and Purchasing accounts |
| `GET /today` | Storekeeper | Open or due count, order day, High TO state, undelivered orders, and `addable_items`: active items not in the open count, with ID, name, category, unit and photo |
| `POST /counts` | Storekeeper | Start today's count, or return the open one |
| `GET /counts`, `GET /counts/:id` | All three | History, or one count with lines and photos |
| `PUT /counts/:id/lines/:itemId` | Storekeeper | Save `{ shelf, storage, revision }`; either quantity may be null. Marks the line confirmed once both are set |
| `POST /counts/:id/lines/:itemId/confirm` | Storekeeper | `{ revision }`: confirm the prefilled values without changing them |
| `POST /counts/:id/lines` | Storekeeper | Add an item that is not due |
| `POST /counts/:id/photos?area=` | Storekeeper | Upload one image as the request body |
| `DELETE /counts/:id/photos/:imageId` | Storekeeper | Remove a photo before submission |
| `POST /counts/:id/submit` | Storekeeper | Submit and return shortages and requests |
| `POST /counts/:id/discard` | Storekeeper | Discard a correction, or a regular count with no items |
| `GET /requests?status=`, `GET /requests/:id` | All three | List, or one request with lines, reasons and evidence |
| `POST /requests/:id/approve` | Purchasing | `{ drops: [{ line_id, reason }] }` |
| `POST /requests/:id/reject` | Purchasing | `{ reason }` |
| `PUT /requests/:id/lines/:lineId/confirmed` | Purchasing | `{ quantity, reason, evidence_image_id? }` |
| `POST /requests/:id/lines/:lineId/evidence` | Purchasing | Upload one image as the request body. It is not shown until an adjustment uses it |
| `POST /requests/:id/receive` | Storekeeper | `{ lines: [{ line_id, received }] }` |
| `GET /images/:id` | All three | Stream one image after checking access |

One more route sits outside this prefix: `POST /api/internal/stocktake/purge` deletes expired photos. It accepts only the signed scheduler request described in section 8.

[contracts.md](contracts.md) gives the exact fields and types.

Errors use `{ error, code, ...details }`, where `error` is a sentence the page can show.

| Status | Code | When |
| --- | --- | --- |
| 400 | `invalid_input` | Wrong type, out of range or missing reason |
| 401, 403 | existing responses | Not signed in, or wrong role |
| 404 | `not_found` | Unknown ID |
| 409 | `request_replaced` | Includes `latest_request_id`, which is null when that supplier has no pending request any more. The page then says so and returns to Orders |
| 409 | `already_decided`, `not_incoming`, `line_finished`, `count_submitted`, `count_discarded`, `cannot_discard`, `image_unavailable` | The state has changed since the page loaded |
| 409 | `line_changed` | Includes the current line |
| 409 | `name_taken` | Duplicate item, supplier, category or username |
| 413, 415 | `image_too_large`, `image_type` | Over 4 MB, or not a complete JPEG |
| 422 | `count_empty` | The count has no items |
| 422 | `count_incomplete` | Includes `missing_items` and `missing_areas` |
| 422 | `supplier_required`, `no_lines_left` | Cannot approve |
| 503 | `stocktake_unavailable`, `image_storage_unavailable` | PostgreSQL or image storage is missing |

## 8. Photos and evidence

Images go to a private Supabase Storage bucket, and PostgreSQL stores only their details. The Fastify server handles every upload and download, so the browser never receives a storage key and role checks stay in one place.

1. The browser resizes the photo to at most 1,600 px on its longest side and converts it to JPEG. This also removes location data.
2. The server checks the role and size, and that the file is a complete JPEG from its first marker to its last, then stores the image under a random name.
3. The server records the image with its file name, stores the file and sets `stored_at`, then sets `attached_at` under the lock after rechecking what the image belongs to. Only attached images are shown or counted.
4. Evidence is uploaded first and attached by the adjustment that uses it, in the same transaction. The line must belong to the request in the URL, and the image must belong to that line and that person. It must also be stored, less than 24 hours old, not deleted and not already used. Otherwise the adjustment is refused with `image_unavailable`, and the form asks for the image again. If the adjustment fails, the evidence stays hidden.
5. An image never attached within 24 hours is deleted by the clean-up job. Because the record exists before the file, an interrupted upload cannot leave an unknown file behind.
6. Images are served as `image/jpeg`. Count photos and evidence use `private, no-store`. Item photos use `private, no-cache` with an ETag: the browser must ask the server each time, the role is checked, and an unchanged photo is not downloaded again.

Vercel limits a request body to 4.5 MB, so the server accepts at most 4 MB.

Item photos use the same checks and are kept until the Admin replaces or removes them. Replacing a photo marks the old one deleted in the same transaction, so its address stops working at once and the clean-up job removes its file. The browser shrinks them to 640 px, and lists load them only as they scroll into view, so no separate thumbnail is needed.

**Count photos expire after 90 days.** From that moment the server refuses to show them, and the count page says "Photo deleted after 90 days". A scheduled job runs every hour and removes up to 100 files each time, using the same signed scheduler pattern as the Slack recovery job, so expiry does not depend on new counts. Removing a photo, and the clean-up job, first set `deleted_at` under the shared lock, then delete the file, then set `purged_at`. An image being cleaned up can therefore never be attached. A file that could not be deleted is tried again in the next run, and a file that is already gone counts as deleted. The job writes one audit line per run as the system, not one event per photo. Order evidence is kept.

At about 350 KB each, 90 days of nine daily photos use roughly 280 MB. Confirm the Supabase plan's storage allowance before launch.

New settings are `SUPABASE_URL`, `SUPABASE_STORAGE_KEY` and `STOCKTAKE_BUCKET`. The storage key is a powerful server secret. Keep it only in the hosting environment, never in the browser or Git. Tests use an in-memory version of the storage interface.

## 9. Database changes and starting data

### Remove the old Stocktake tables

The client approved deleting the old Stocktake data, and confirmed on 12 December 2026 that it is all test data. These nine tables need no data backup and no further approval before they are dropped. Drop exactly these nine tables, in this order:

1. `delivery_lines`
2. `deliveries`
3. `purchase_order_lines`
4. `purchase_orders`
5. `stock_counts`
6. `stocktake_sessions`
7. `soiled_linen_reports`
8. `stock_items`
9. `tool_access`

`tool_access` has a generic name, but the only tool it ever granted was the old Stocktake. Nothing else uses it.

Use `drop table if exists` **without `cascade`**. If something unexpected depends on one of these tables, the migration then stops instead of deleting it too. Do not edit or delete the old migration files, because databases may already have them recorded as applied.

### Order of work

1. One migration drops the old tables. A second expands the role constraint and creates the new tables. Both must have timestamps after `20261208160000`.
2. Rehearse both on the disposable PostgreSQL test database, with and without the old tables present.
3. Before Production, list the row counts again and make the usual private database export. On 12 December 2026 all nine tables existed in Production. `stock_items` had 232 rows, `purchase_order_lines` 9, `stocktake_sessions` 2, `stock_counts` 2 and `purchase_orders` 1. The other four were empty.
4. Apply the migrations before deploying the app. The current app does not use the old tables and works with the wider role constraint.
5. Create the storage bucket and settings, import the Catalogue, then create accounts.

**The drop cannot be undone by rolling back the app.** Only the export from step 3 can restore that data.

### Import the Catalogue

A script reads `items.csv` and `suppliers.csv` from paths given to it, checks every row, and imports them in one transaction. It matches rows by `import_key` or supplier `code` and adds only missing ones, so running it again never overwrites an Admin's edits. It reports the counts in PRD section 12: 232 items, 30 suppliers, 22 items without a supplier, 12 without a PAR and 86 without a price.

- Categories come from the CSV. Every item's High TO percentage starts at 15, and the switch starts off.
- Capital Linen gets order days Monday to Sunday, cover day Thursday and cover 10%. Other suppliers get Monday and Thursday with no cover.
- `order_pack_size` is not imported. It contains only 1 or blank, and the PRD does not use it.

The CSV files are excluded from Git by the `data/` rule. They contain purchase prices, so pass them to the script privately.

## 10. Failure cases

| Case | Behaviour |
| --- | --- |
| Connection drops while counting | The page keeps the entry on the device, marks it "Not saved" and retries. Submit stays unavailable until everything is saved |
| Two Storekeepers count the same item | The first save wins. The second is refused with `line_changed`, and the page shows both values for a fresh check |
| Photo upload fails | Quantities are unaffected. The area shows "Upload failed" with a Retry button |
| Purchasing approves a replaced request | Refused with `request_replaced`. The page opens the latest request |
| Two people approve together | One succeeds. The other sees that it was already approved and by whom |
| Submit is pressed twice or the reply is lost | The second call returns the first result |
| Received quantity was mistyped | A confirmation step shows any Short before saving. The next physical count corrects the stock |
| Catalogue changes during an open count | Names and units update. PAR and percentages are read on submission. A deactivated item is removed from the open count |
| An item or supplier is deactivated while on order | Existing requests can still be decided and received. An item whose supplier is inactive is treated as having no supplier |
| Image storage is unavailable | Counting continues, but submission waits for the photos |

## 11. FigCraft brief

### Direction

Follow the existing StayCrew interface: the shell in [`shell.js`](../../../public/shell.js), tokens in [`style.css`](../../../public/style.css), Plus Jakarta Sans, deep green for the main action, white cards on a pale background. It is light mode only and has no ambient motion. All interface text is in English.

**Chosen count style (12 December 2026):** option B, one item at a time, with large Shelf and Storage fields and plus and minus buttons. Reference: [`mockups/options/S2-B-one-at-a-time-390.png`](mockups/options/S2-B-one-at-a-time-390.png). Because a full count has 232 items, S2 also needs an **All items** view so the Storekeeper can see and jump to any item. The other two options stay in `mockups/options/` as a record.

**Changes after client review (12 December 2026)**, all in [PRD section 17](PRD.md#17-changes-after-approval). References: the client's four screenshots of an earlier tool, followed in layout and spirit only.

- **Count screen (S2):** item photo with a "No photo" placeholder, name, unit, category badge and High TO label; Shelf and Storage fields with a light minus button and a dark green plus button; a "Stock vs PAR" card with a progress bar to PAR, On hand, Incoming, Expected stock and a highlighted "To order N"; prefilled values marked "From last count" with a **Confirm count** button until confirmed. This replaces the earlier rule that PAR is hidden while counting.
- **All items list:** two columns on desktop, each row with the item photo, name, category badge, a counted check on the photo, and an "on hand / PAR" chip coloured by status.
- **Review count (S4):** a table with Item and supplier, Shelf, Storage, On hand, Incoming, PAR, Result (OK, Order N, No supplier) and an Edit link, plus a summary line and **Finish & send for approval**.
- **PO numbers:** every request shows its PO number, such as PO-0003, in lists, headings and the timeline.
- **High TO (S13):** one switch for all items at the top, then a searchable list of items with a percentage each, and a note that 0% leaves an item unchanged.
- **Item photos:** thumbnail column in the Catalogue table and a photo upload on Edit item.
- **Menu icons:** Count uses a checklist icon, Orders uses a shopping basket icon, on both phone and desktop navigation.

Make frames at **390 × 844** (phone) and **1440 × 900** (desktop). The Count and Receive screens are used while standing in a store room, so design those on the phone first. Touch targets are at least 44 px. Show status with text or an icon as well as colour.

Use real item names from the PRD and Catalogue. Do not put phone numbers or real email addresses in mockups.

### Frames

| ID | Screen | Role | Key content and action |
| --- | --- | --- | --- |
| S1 | Count, not started | Storekeeper | Date, number due, whether today is an order day, undelivered-order reminder. **Start count** |
| S2 | Count, in progress | Storekeeper | Item card with photo, Shelf and Storage fields, Stock vs PAR preview, Confirm count, Previous and Next, search, "Not counted" filter and an All items view. **Review count** |
| S3 | Count photos | Storekeeper | Nine named areas with empty, uploading, done and failed states. **Take photo** |
| S4 | Review and submit | Storekeeper | Missing items and photos, or the result table with OK, Order N and No supplier per item. **Finish & send for approval** |
| S5 | Count result | Storekeeper | Shortages grouped by supplier, with requests created and shortages waiting for the next order day |
| S6 | Orders list | All three | Filters for Pending, Incoming and History; supplier, item count, date and status. Purchasing sees Pending first |
| S7 | Request, pending | Purchasing | Items with stock, incoming, PAR and order quantity; any active increase; price or "No price"; a drop control per item. **Approve order**, with Reject as secondary |
| S8 | Request, incoming | Purchasing | Requested and confirmed quantities. **Adjust quantity** opens a form with quantity, reason and image |
| S9 | Receive delivery | Storekeeper | Expected quantity and a received input per item, plus a Short preview. **Save delivery** |
| S10 | Request, finished | All three | Requested, confirmed, received and Short quantities, dropped items, reasons, evidence and timeline |
| S11 | Catalogue, Items | Admin | Search, category and missing-data filters, table with a photo thumbnail. **Add item** |
| S12 | Catalogue, Suppliers | Admin | Supplier, order days and weekend cover. **Add supplier** |
| S13 | Catalogue, High TO | Admin | One High TO switch for all items, with the date it was switched on, and a searchable item list with a percentage for each |
| S14 | Edit item | Admin | All FR-03 fields, High TO percentage, photo upload, count frequency and active state. **Save item** |
| S15 | Count history and detail | All three | Past counts, quantities, photos and who submitted them |
| S16 | Stocktake accounts | Admin | List and form with username, password and role. **Create account** |

S1 to S10 need both widths. S11 to S16 need desktop frames, plus phone frames for S11, S13 and S14.

### Responsive layout

- **Phone:** one column. Item rows stack the name above two equal inputs. Progress and the main action stay reachable at the bottom, above the tab bar, without covering the focused input. The number keypad opens for quantities.
- **Desktop:** the existing sidebar stays. Count uses a category list beside the items. Orders show the list beside the selected request. The Catalogue uses a table.

### States

| State | Show on |
| --- | --- |
| Loading | S2, S6, S11 |
| Empty | S1 with nothing due, S6 with no pending requests, S15 with no counts |
| Saving, saved, not saved | S2 |
| Same-day correction, photos not required | S2, S4 |
| Photo deleted after 90 days | S15 |
| Validation error | S4, S8, S9, S14 |
| Request replaced by a newer count | S7 |
| No supplier, approval unavailable | S7 |
| Partly received | S6, S9 |
| High TO on, and High TO with weekend cover | S2, S7, S13 |
| Prefilled and not confirmed, then confirmed | S2 |
| Item without a photo | S2, S11, S14 |
| Success | S5, after approving S7, after saving S9 |

Include a short note for behaviour a still frame cannot show: automatic saving, retry, the recount message after a delivery, and keyboard order through Shelf then Storage.

## 12. Design decisions and assumptions

These fill gaps in the PRD without changing its requirements.

| Decision | Reason |
| --- | --- |
| Unfinished counts keep their original date | Otherwise a Monday count finished on Tuesday would lose Monday's orders |
| The first count includes all items | Nothing has been counted before, so every item is due |
| A second count on the same day is a correction. It starts empty and needs at least one item | The Storekeeper can fix specific items without taking the photos again |
| A delivery is added to the storage value in the open count, and the line must be confirmed again | Prevents ordering the delivered goods twice |
| All three Stocktake roles can view counts and photos | The photos are evidence for the request Purchasing approves |
| PAR is shown while counting | The client asked for it after review. It replaces the earlier choice to hide it |
| Goods received after a count are added to the prefilled storage value | Deliveries are not split between shelf and storage, so storage is the default and the Storekeeper corrects it |
| The PO number is given when a request is created, not when it is approved | The client's reference shows a number while still waiting for approval |
| Only the Admin adds item photos | Chosen by the client |
| Only PostgreSQL is supported | Production uses it, and one implementation is safer than two |
| Orders refresh when the page regains focus and every 30 seconds while visible | Hosted StayCrew already uses polling, not live sockets |

## 13. Acceptance criteria

| ID | Criterion | PRD |
| --- | --- | --- |
| SA-01 | A test calls every route as each role and signed out. Results match section 4 | FR-01, FR-02, AC-01 |
| SA-02 | A Storekeeper or Purchasing user signing in sees only their own navigation, never the Admin interface | FR-02 |
| SA-03 | The import loads the expected counts. A second run changes nothing and keeps an Admin's edit | FR-06, AC-02 |
| SA-04 | Admin changes to items, suppliers, frequency and order days are saved and recorded. Missing-data filters show 22, 12 and 86 items after import | FR-03 to FR-05, FR-07, FR-38, FR-40, AC-03, AC-04 |
| SA-05 | All PRD calculation examples pass, including High TO with weekend cover. One switch turns High TO on for every item, and an item at 0% is not raised | FR-08 to FR-10, FR-13, FR-33, FR-34, AC-05, AC-06, AC-17 |
| SA-06 | After an initial full count, due lists contain 25, 62, 88 and 232 items. Missed, follow-up and added items also work | FR-12, FR-41, FR-42, AC-24, AC-25 |
| SA-07 | A part-finished count survives a reload and a lost connection. Prefilled values survive too, and stay unconfirmed until edited or confirmed | FR-14, FR-15, NFR-02, AC-07, AC-28 |
| SA-08 | Submission is refused with a precise list of missing items and photo areas. A same-day correction needs no photos, and expired photos are deleted | FR-16, FR-36, AC-08, AC-21, AC-27 |
| SA-09 | Order days, replacement, carried lines, missing PAR and reassigned suppliers follow section 6 | FR-19 to FR-22, FR-37, FR-39, AC-09, AC-13, AC-23, AC-26 |
| SA-10 | When submitting and approving run at the same time, no quantity becomes incoming twice | FR-25, FR-26, NFR-03, AC-10 |
| SA-11 | Approve, drop, reject and adjust enforce reasons and limits. Reasons and evidence are visible to the Storekeeper | FR-24, FR-27, FR-30, FR-31, AC-14, AC-18 to AC-20 |
| SA-12 | Receiving handles full, separate and Short deliveries, and a delivery during an open count asks for a recount | FR-17, FR-28, FR-29, AC-11, AC-12, AC-15, AC-22 |
| SA-13 | Images can be opened only by the three Stocktake roles. Wrong types and oversized files are refused | FR-02, FR-18, FR-30, FR-36 |
| SA-14 | Every listed change creates one event with the right person and time | NFR-04 |
| SA-15 | A 232-item count can be completed at 390 px and by keyboard. High TO, weekend cover and "No price" labels are visible | FR-11, FR-23, FR-35, NFR-01, NFR-05, NFR-06, AC-16 |
| SA-16 | Operations can be called without HTTP and return the same JSON | FR-32 |
| SA-17 | The migrations work with and without the old tables. Only the nine listed tables are removed, and existing StayCrew tests still pass | PRD section 15 |
| SA-18 | The count screen preview and the Review count result match the server's order calculation for the same quantities | FR-44, FR-45, AC-30, AC-31 |
| SA-19 | An Admin can upload, replace and remove an item photo, and no other role can. It shows in the count, list and Catalogue | FR-43, AC-29 |
| SA-20 | Requests get sequential PO numbers, and a replaced request keeps its number | FR-46, AC-32 |

## 14. Open questions

The Catalogue questions in [PRD section 16](PRD.md#16-open-questions) need answers before launch. They do not block the mockups.

## 15. Handoff

- **Stage 2, mockups:** use section 11. Export reference PNGs to `docs/features/stocktake/mockups/`, named by frame ID and width, for example `S2-count-in-progress-390.png`.
- **Stage 3, plan:** shared files that need coordination are `src/db/types.ts`, `src/auth/`, `src/build-app.ts`, `src/assistant/routes.ts`, `src/features/preferred-property/routes.ts`, `public/shell.js` and every page that calls `/api/me`. Complete the role and session changes before the Stocktake pages.
- **Documentation to update during implementation:** access decision 0002, the Stocktake line in the PostgreSQL guide, the README and the feature index.
