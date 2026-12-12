# Stocktake: implementation contracts

**Status:** Frozen for implementation (task T01)
**Date:** 12 December 2026
**Sources:** [PRD.md](PRD.md) §4, §7, §8, §10; [system-design.md](system-design.md) §3–§10; [plan.md](plan.md) §2, §4, §7, §9, T01

This file records the contract every Stocktake builder shares. Names, fields, roles and rules are copied from the sources above. Nothing here adds a product rule. Opus settled the technical gaps on 12 December 2026 during review; they are in [section 8](#8-response-types) and [section 9](#9-gaps-settled-during-review).

## 1. Route ownership and actor shape

All HTTP handlers live in `src/features/stocktake/` and only validate input, resolve the actor, call an operation and translate its result (plan §4).

| Route file | Paths it owns |
| --- | --- |
| `catalogue-routes.ts` | `GET /catalogue`; `/items*`; `/suppliers*`; `/categories*`; `/settings/high-to` |
| `account-routes.ts` | `/accounts*` |
| `count-routes.ts` | `/today`; `/counts*` |
| `request-routes.ts` | `/requests*` |
| `image-routes.ts` | `/images/:id` |
| `purge-routes.ts` | `/api/internal/stocktake/purge` |

Every public operation takes the database, its input, and a trusted actor `{ userId, role, via }`. It checks permission itself and returns structured data with no HTTP dependency (plan §4; FR-32). `userId` is a number and `role` is the current database role. `via` is `web`, `slack` or `system`. Only the clean-up job uses `system`, with `userId: null`.

Roles are `admin`, `storekeeper`, `purchasing`, `cleaner`. Only the first three reach Stocktake; `cleaner` is refused (design §4).

## 2. Common rules

- Every Stocktake route starts with `/api/stocktake`, except `POST /api/internal/stocktake/purge` (design §7).
- Requests and responses are JSON unless the route states that the image is the request body.
- Every route except the purge route needs a session. Authentication is checked before the PostgreSQL availability check: signed-out callers get 401, disallowed roles 403 (plan §4).
- An allowed Stocktake action on a database without PostgreSQL returns `503 stocktake_unavailable` (design §3, plan §4).
- Errors are `{ error, code, ...details }`, where `error` is a displayable sentence (design §7).
- Every write that can affect a count, a request or the order calculation takes the single Stocktake advisory transaction lock before checking mutable state (design §6, plan §4).
- Image bytes are uploaded before the lock and attached under it (design §6).
- Repeating an action that already succeeded changes nothing (NFR-03).
- Quantities are whole numbers. PAR is at most 99,999; an entered quantity at most 999,999; stored and calculated quantities up to 2,000,000,000 (design §5, plan §4).
- The server owns all order arithmetic; no response field is calculated by the browser (plan §4).

## 3. Endpoint contracts

### 3.1 Catalogue

`GET /api/session` belongs to T03, not to Stocktake. It returns `{ user_id, username, role }` for any signed-in user and 401 otherwise.

Every route below can also return 401, 403 and `503 stocktake_unavailable`, even where its row does not repeat them.

| Method and path | Roles | Input | Response | Errors |
| --- | --- | --- | --- | --- |
| `GET /catalogue` | Admin | none | Items, suppliers, categories, and counts of items missing a PAR, a supplier or a price | 401, 403, 503 |
| `POST /items`, `PUT /items/:id` | Admin | Item fields: `name` string, `category_id`, `count_unit` string, `par` integer ≤ 99,999 or null, `supplier_id` or null, `purchase_price` or null, `supplier_reference`, `notes`, `count_frequency`, `high_to_pct` integer 0–100, `active` boolean | The saved item | 400 `invalid_input`, 404 `not_found`, 409 `name_taken`, 503 |
| `POST /items/:id/photo`, `DELETE /items/:id/photo` | Admin | Image as the request body (upload/replace); no body (remove) | Item photo reference | 400, 404 `not_found`, 413 `image_too_large`, 415 `image_type`, 503 `image_storage_unavailable` |
| `POST /suppliers`, `PUT /suppliers/:id` | Admin | `name`, `email`, `phone`, `website_url`, `order_days` (ISO weekdays, 1 = Monday, at least one), `cover_day` or null, `cover_pct` integer 0–100, `active` | The saved supplier. The server creates `code` from the name and never changes it | 400 `invalid_input` (including an empty order-day set), 404, 409 `name_taken`, 503 |
| `POST /categories`, `PUT /categories/:id` | Admin | `name` | The saved category | 400 `invalid_input`, 404, 409 `name_taken`, 503 |
| `PUT /settings/high-to` | Admin | `{ on }` boolean | High TO state, including `high_to_since` and `updated_at` | 400 `invalid_input`, 503 |
| `GET /accounts`, `POST /accounts` | Admin | Create only: `username`, `password`, `role` of `storekeeper` or `purchasing` | Account list; the created account | 400 `invalid_input`, 409 `name_taken`, 503 |

`count_frequency` is one of `daily`, `twice_weekly`, `weekly`, `monthly` (design §6). Supplier `order_days` uses ISO weekdays with 1 = Monday (design §5).

### 3.2 Counting

| Method and path | Roles | Input | Response | Errors |
| --- | --- | --- | --- | --- |
| `GET /today` | Storekeeper | none | Open or due count, whether the date is an order day, High TO state, undelivered orders, and `addable_items` | 401, 403, 503 |
| `POST /counts` | Storekeeper | none | Today's count, or the already-open one | 503 |
| `GET /counts`, `GET /counts/:id` | Admin, Storekeeper, Purchasing | `?before=<count id>`; one count ID | Count history; one count with its lines and photos | 404 `not_found`, 401, 403, 503 |
| `PUT /counts/:id/lines/:itemId` | Storekeeper | `{ shelf, storage, revision }`; either quantity may be null | The saved line with its new `revision`, `confirmed` state and preview fields | 400 `invalid_input`, 404, 409 `line_changed` (includes the current line), 409 `count_submitted`, 409 `count_discarded`, 503 |
| `POST /counts/:id/lines/:itemId/confirm` | Storekeeper | `{ revision }` | The confirmed line | 400, 404, 409 `line_changed`, 409 `count_submitted`, 409 `count_discarded`, 503 |
| `POST /counts/:id/lines` | Storekeeper | `{ item_id }`, an active item | The added line, or the existing one if the item is already in the count | 400 `invalid_input` (inactive item), 404, 409 `count_submitted`, 409 `count_discarded`, 503 |
| `POST /counts/:id/photos?area=` | Storekeeper | Image as the request body; `area` query parameter | The stored photo reference | 400, 404, 413 `image_too_large`, 415 `image_type`, 409 `count_submitted`, 409 `count_discarded`, 503 `image_storage_unavailable` |
| `DELETE /counts/:id/photos/:imageId` | Storekeeper | none | The remaining photo state | 404 `not_found`, 409 `count_submitted`, 409 `count_discarded`, 503 |
| `POST /counts/:id/submit` | Storekeeper | none | Shortages and the requests created, exactly as saved in the count's `result` | 404, 409 `count_discarded`, 422 `count_empty` (no lines), 422 `count_incomplete` (includes `missing_items` and `missing_areas`), 503 |
| `POST /counts/:id/discard` | Storekeeper | none | The discarded count | 404, 409 `count_submitted`, 409 `count_discarded`, 409 `cannot_discard`, 503 |

`addable_items` is settled: active items not in the open count, each with ID, name, category, unit and photo (plan §2 Q5; design §7).

A submit retry returns the stored `result` unchanged, including after later Catalogue edits (design §6). A discarded count is refused with `count_discarded`; a second discard is refused with `count_discarded` and an ineligible one with `cannot_discard`.

### 3.3 Requests and receiving

| Method and path | Roles | Input | Response | Errors |
| --- | --- | --- | --- | --- |
| `GET /requests?status=`, `GET /requests/:id` | Admin, Storekeeper, Purchasing | `status` of `pending`, `incoming` or `history`; optional `q` for a PO number or supplier; `?before=<request id>`. Or one request ID | Requests with PO number, status, dates and lines, reasons and evidence | 404 `not_found`, 401, 403, 503 |
| `POST /requests/:id/approve` | Purchasing | `{ drops: [{ line_id, reason }] }` | The now-incoming request | 400 `invalid_input` (missing reason), 404, 409 `already_decided`, 409 `request_replaced` (includes `latest_request_id`), 422 `supplier_required`, 422 `no_lines_left`, 503 |
| `POST /requests/:id/reject` | Purchasing | `{ reason }` (required) | The rejected request | 400 `invalid_input`, 404, 409 `already_decided`, 409 `request_replaced`, 422 `supplier_required`, 503 |
| `PUT /requests/:id/lines/:lineId/confirmed` | Purchasing | `{ quantity, reason, evidence_image_id? }` | The adjusted line | 400 `invalid_input` (increase, or missing reason), 404, 409 `not_incoming`, 409 `line_finished`, 409 `image_unavailable`, 503 |
| `POST /requests/:id/lines/:lineId/evidence` | Purchasing | Image as the request body | The stored, unattached evidence reference | 400, 404, 413 `image_too_large`, 415 `image_type`, 409 `not_incoming`, 409 `line_finished`, 503 `image_storage_unavailable` |
| `POST /requests/:id/receive` | Storekeeper | `{ lines: [{ line_id, received }] }` | The request's persisted state after the receipt | 400 `invalid_input`, 404, 409 `not_incoming`, 409 `line_finished`, 503 |
| `GET /images/:id` | Admin, Storekeeper, Purchasing | Image ID | The image as `image/jpeg` | 404 `not_found` (also for an unattached, deleted or expired image), 401, 403, 503 |

Settled in plan §2 Q7: the "No supplier" request is read-only for Purchasing. It has no approve, drop or reject controls, and the server refuses all three with `422 supplier_required` (design §6).

Settled in plan §2 Q6: `request_replaced` includes `latest_request_id`, which is null when that supplier has no pending request any more. The page then says so and returns to Orders.

Receipt rules (design §6): lines without an entry stay incoming; `short = max(0, expected − received)` where expected is `confirmed`, otherwise `requested`; overdelivery is accepted; a receipt with several lines validates all of them before saving any.

Adjustment rules (design §6): the new quantity must be below the current expected quantity and at least 0; a reason is required; an equal value changes nothing; zero finishes the line. Evidence must belong to that line and that person, be stored, less than 24 hours old, not deleted and not already used.

### 3.4 Internal route

| Method and path | Roles | Input | Response | Errors |
| --- | --- | --- | --- | --- |
| `POST /api/internal/stocktake/purge` | Signed scheduler request only | Signed scheduler request (design §8) | `{ deleted, failed, remaining }` | 401 unless signed for the Stocktake scope; 503 if the scheduler secret or image storage is missing |

Each run deletes at most 100 objects, using the same signed scheduler pattern as the Slack recovery job with a distinct Stocktake signature scope (plan T14).

## 4. Field names and types used across responses

These are the field names the sources state. Where a source names a field without a type, the type below is the one the data model implies.

| Field | Type | Source |
| --- | --- | --- |
| `shelf`, `storage` | whole number or null | design §5, §7 |
| `on_hand` | whole number (shelf + storage) | design §6; PRD §4 |
| `incoming` | whole number | design §5, §6 |
| `par` | whole number ≤ 99,999, or null | design §5; PRD §8 |
| `effective_par` | whole number | design §6 |
| `preview_order` | whole number ≥ 0 | design §6 |
| `shortage` | whole number ≥ 0 | design §5, §6 |
| `confirmed` | boolean on a count line; whole number or null on a request line | design §5, §6 |
| `revision` | integer from a database sequence, never reused | design §5 |
| `count_date` | local date in `STOCKTAKE_TIME_ZONE` (`Australia/Sydney`) | design §6 |
| `kind` | `regular` or `correction` | design §5 |
| count `status` | `open`, `submitted`, `discarded` | design §5 |
| request `status` | `pending`, `replaced`, `rejected`, `incoming`, `received`, `closed` | design §5, §6 |
| `po_number` | string `PO-` plus four digits; null for "No supplier" | design §6; PRD §8 FR-46 |
| `high_to_pct` | integer 0–100, default 15 | design §5 |
| `cover_pct` | integer | design §5 |
| `order_days` | ISO weekdays, 1 = Monday | design §5 |
| `image.kind` | `count_area`, `order_evidence`, `item_photo` | design §5 |
| `high_to_on` | boolean | design §5 |
| `high_to_since`, `stored_at`, `attached_at`, `deleted_at`, `purged_at` | `timestamptz` or null | design §5 |

Count lines carry `due_reason`, `shelf`, `storage`, `confirmed`, `revision`, `counted_by`, `counted_at`; after submission they also carry `par`, `high_to_pct`, `cover_pct`, `effective_par`, `incoming` and `shortage` (design §5). Count responses also carry the preview fields `on_hand`, `incoming`, `par`, `effective_par` and `preview_order` (design §6).

Request lines carry `requested`, `confirmed`, `received`, `received_by`, `received_at`, `drop_reason`, the item name, unit and price at the time, and the calculation behind the quantity: `source_count_id`, `shelf`, `storage`, `incoming`, `par`, `high_to_pct`, `cover_pct`, `effective_par` (design §5).

The nine count areas are right shelf, middle shelf, left shelf, back shelf 1, back shelf 2, storage right, storage left, storage back and unpacked (PRD §8 FR-36).

## 5. Error codes

| Status | Code | When |
| --- | --- | --- |
| 400 | `invalid_input` | Wrong type, out of range, or missing reason |
| 401, 403 | existing responses | Not signed in, or wrong role |
| 404 | `not_found` | Unknown ID |
| 409 | `request_replaced` | Includes `latest_request_id`, null when that supplier has no pending request |
| 409 | `already_decided` | Includes `status` and `decided_by` |
| 409 | `not_incoming` | The request is pending, replaced, rejected, received or closed. Includes `status` |
| 409 | `line_finished` | The line was dropped, received or confirmed as 0. Includes `line_ids` |
| 409 | `count_submitted`, `count_discarded`, `cannot_discard`, `image_unavailable` | The state changed since the page loaded |
| 409 | `line_changed` | Includes the current line |
| 409 | `name_taken` | Duplicate item, supplier, category or username |
| 413, 415 | `image_too_large`, `image_type` | Over 4 MB, or not a complete JPEG |
| 422 | `count_empty` | The count has no items |
| 422 | `count_incomplete` | Includes `missing_items` and `missing_areas` |
| 422 | `supplier_required`, `no_lines_left` | Cannot approve |
| 503 | `stocktake_unavailable`, `image_storage_unavailable` | PostgreSQL or image storage is missing |

## 6. Reserved coordination items

### 6.1 Migration filenames

Reserved by T02a and T02b. No other task writes a migration for this feature.

| Order | File | Purpose |
| --- | --- | --- |
| 1 | `supabase/migrations/20261212090000_stocktake_retire_legacy.sql` | Drop the nine legacy tables |
| 2 | `supabase/migrations/20261212090100_stocktake_v2.sql` | Widen the role constraint and create the ten Stocktake tables |

Existing migration files are not edited. Later schema changes use a new forward migration coordinated with this owner (plan §9).

### 6.2 Advisory lock identity

Stocktake uses one transaction lock: `pg_advisory_xact_lock(8020, 2)`. The keys `(8020, 1)` and `(8020, 4020)` already belong to account setup and the SQLite import. T06 provides the only helper that takes the lock. Every mutation listed in design §6 uses it, and no task adds a second key.

### 6.3 Test fixture ownership

| Fixture | Owner |
| --- | --- |
| `integration/postgres/global-setup.ts` | T02a |
| `integration/postgres/stocktake-fixture.ts` | T02b |
| Role creation and migration application once per database test run | T02a |

Later fixture changes are queued through one owner (plan §9). Test files must not create roles or apply migrations themselves.

## 7. Settled answers that shape these contracts

| Was | Answer |
| --- | --- |
| Q3 | A delivery is added to a nonblank Storage value in the open count. A blank value stays blank. The line gets a new revision and must be confirmed again. Nothing is cleared. |
| Q4 | A stale save is refused with `line_changed`. The page shows both values for a fresh check. |
| Q5 | `GET /today` returns `addable_items`: active items not in the open count, with ID, name, category, unit and photo. |
| Q6 | `latest_request_id` is null when the supplier has no pending request. The page says so and returns to Orders. The old request keeps its PO number and shows Replaced. |
| Q7 | The No supplier list is read-only for Purchasing. It has no Approve, Drop or Reject controls, and the server refuses all three. |

## 8. Response types

These are exact. T06 writes them in `types.ts`. Changing one needs agreement from every task that uses it.

All IDs are numbers. Times are ISO 8601 strings in UTC. Dates are `YYYY-MM-DD` in Sydney time. Prices are numbers in Australian dollars. Extra detail never replaces a listed field.

```ts
type Frequency = "daily" | "twice_weekly" | "weekly" | "monthly";
type Area = "right_shelf" | "middle_shelf" | "left_shelf" | "back_shelf_1" | "back_shelf_2"
  | "storage_right" | "storage_left" | "storage_back" | "unpacked";
type Person = { user_id: number; username: string };
type HighTo = { on: boolean; since: string | null };

// Catalogue
type Category = { id: number; name: string };
type Supplier = {
  id: number; code: string; name: string; email: string | null; phone: string | null;
  website_url: string | null; order_days: number[]; cover_day: number | null;
  cover_pct: number; active: boolean;
};
type Item = {
  id: number; name: string; category_id: number; count_unit: string; par: number | null;
  supplier_id: number | null; purchase_price: number | null; supplier_reference: string | null;
  notes: string | null; count_frequency: Frequency; high_to_pct: number; active: boolean;
  image_id: number | null;
};
type CatalogueResponse = {
  items: Item[]; suppliers: Supplier[]; categories: Category[]; high_to: HighTo;
  missing: { par: number; supplier: number; price: number };   // active items only
};
type ItemPhotoResponse = { image_id: number | null };
type AccountsResponse = {
  accounts: { user_id: number; username: string; role: "storekeeper" | "purchasing" }[];
};

// Counting
type ItemSummary = {
  item_id: number; name: string; category: string; count_unit: string; image_id: number | null;
};
type CountLine = ItemSummary & {
  supplier_name: string | null;
  due_reason: "scheduled" | "follow_up" | "added";
  shelf: number | null; storage: number | null;
  confirmed: boolean; from_last_count: boolean; revision: number;
  counted_by: Person | null; counted_at: string | null;
  on_hand: number | null;              // null until both quantities are present
  incoming: number; par: number | null;
  high_to_pct: number; cover_pct: number;   // the percentages applied, 0 when not in use
  effective_par: number | null; preview_order: number | null;
  result: "ok" | "order" | "no_supplier";
  no_par: boolean;
};
type Photo = { image_id: number | null; area: Area; taken_at: string; expired: boolean };
type Count = {
  id: number; count_date: string; kind: "regular" | "correction";
  status: "open" | "submitted" | "discarded";
  started_by: Person; started_at: string;
  submitted_by: Person | null; submitted_at: string | null;
  high_to_on: boolean; lines: CountLine[]; photos: Photo[];
};
type TodayResponse = {
  date: string; is_order_day: boolean; next_order_day: string;
  due_count: number;                   // items a new count would contain
  next_kind: "regular" | "correction";
  open_count: Count | null; high_to: HighTo;
  undelivered: { request_id: number; po_number: string; supplier_name: string }[];
  addable_items: ItemSummary[];
};
type CountsResponse = {
  counts: {
    id: number; count_date: string; kind: "regular" | "correction";
    submitted_by: Person; submitted_at: string; line_count: number; photo_count: number;
  }[];
  next_before: number | null;
};
type LineResponse = { line: CountLine };
type SubmitResult = {
  count_id: number; count_date: string; submitted_at: string;
  requests: {
    request_id: number; po_number: string | null; supplier_id: number | null;
    supplier_name: string | null; lines: { item_id: number; name: string; count_unit: string; requested: number }[];
  }[];
  waiting: {                           // shortages with no order day today
    item_id: number; name: string; count_unit: string; shortage: number;
    supplier_name: string | null; next_order_day: string;
  }[];
};

// Requests
type RequestStatus = "pending" | "replaced" | "rejected" | "incoming" | "received" | "closed";
type RequestLine = {
  id: number; item_id: number; name: string; count_unit: string; image_id: number | null;
  price: number | null; requested: number; confirmed: number | null;
  received: number | null; received_by: Person | null; received_at: string | null;
  expected: number; short: number; finished: boolean; drop_reason: string | null;
  source_count_id: number; shelf: number; storage: number; incoming: number;
  par: number; high_to_pct: number; cover_pct: number; effective_par: number;
  adjustments: { at: string; by: Person; from: number; to: number; reason: string; image_id: number | null }[];
};
type RequestSummary = {
  id: number; po_number: string | null; supplier_id: number | null; supplier_name: string | null;
  status: RequestStatus; partly_received: boolean; line_count: number;
  created_at: string; decided_at: string | null; reject_reason: string | null;
};
type RequestDetail = RequestSummary & {
  count_id: number; count_date: string; decided_by: Person | null;
  replaced_by: number | null; latest_request_id: number | null; read_only: boolean;
  lines: RequestLine[];
  timeline: { at: string; action: string; by: Person | null; text: string }[];
};
type RequestsResponse = {
  requests: RequestSummary[]; counts: { pending: number; incoming: number };
  next_before: number | null;
};
type EvidenceResponse = { image_id: number };
```

| Route | Returns |
| --- | --- |
| `GET /catalogue` | `CatalogueResponse` |
| `POST` or `PUT` for an item, supplier or category | `Item`, `Supplier` or `Category` |
| Item photo upload or removal | `ItemPhotoResponse` |
| `PUT /settings/high-to` | `HighTo` |
| `GET /accounts`; `POST /accounts` | `AccountsResponse`; one account from that list |
| `GET /today` | `TodayResponse` |
| `POST /counts`, `GET /counts/:id`, discard | `Count` |
| `GET /counts` | `CountsResponse` |
| Save, confirm or add a line | `LineResponse` |
| Count photo upload or removal | `{ photos: Photo[] }` |
| Submit | `SubmitResult` |
| `GET /requests` | `RequestsResponse` |
| `GET /requests/:id`, approve, reject, adjust, receive | `RequestDetail` |
| Evidence upload | `EvidenceResponse` |

Creating something returns 201. Every other success returns 200, including `POST /counts` when a count is already open.

Error details:

```ts
type ErrorResponse = { error: string; code: string };
// invalid_input    + { fields: { field: string; message: string }[] }
// line_changed     + { line: CountLine }
// count_incomplete + { missing_items: { item_id: number; name: string }[]; missing_areas: Area[] }
// request_replaced + { latest_request_id: number | null }
// already_decided  + { status: RequestStatus; decided_by: Person }
// not_incoming     + { status: RequestStatus }
// line_finished    + { line_ids: number[] }
```

## 9. Gaps settled during review

| Gap | Decision |
| --- | --- |
| Lock key | `(8020, 2)`, see section 6.2 |
| Actor | `userId` is a number, or null for `system`. `via` is `web`, `slack` or `system` |
| Paging | `GET /counts` returns submitted counts, newest first, 30 at a time. `GET /requests` does the same for `history`. Pending and incoming requests are returned in full. `next_before` is null on the last page |
| `status=history` | Received, closed, rejected and replaced requests |
| "No supplier" list | It appears in `pending` with `read_only: true`, null supplier and null PO number |
| Repeated approve or reject | Refused with `already_decided`, and nothing changes |
| Repeated adjustment with the same value | Returns 200 with the current request and records nothing |
| Repeated receipt | Refused with `line_finished`. The page reloads the request and shows what was saved |
| A count with no items | `422 count_empty`. `count_incomplete` is only for missing items or photos |
| An image that cannot be shown | Always `404 not_found`, so the reply does not reveal why. `Photo.expired` tells the count page when to say "Photo deleted after 90 days" |
| `image_unavailable` | Used only when an adjustment refers to evidence it cannot use |
| `already_received` | Replaced by `line_finished`, which also covers dropped lines and lines confirmed as 0 |
| `due_reason` | An overdue item is `scheduled` |
| Purge signature | Same headers as the Slack job, `x-staycrew-timestamp` and `x-staycrew-signature`, and the same 60-second limit. The signed text is `staycrew:stocktake-purge:v1:<timestamp>`, so a Slack signature cannot be reused. Unlike the Slack job, it does not accept the secret as a bearer token |
| Validation detail | `invalid_input` lists each field and a message the page can show beside it |

There are no open points. A task that finds a new gap stops and reports it instead of choosing an answer.

## Gaps found while building

- **T06 and T08, High TO update response.** Section 3.1 requires `high_to_since` and `updated_at` in the response to `PUT /api/stocktake/settings/high-to`. Section 8 declares the exact response as `HighTo`, whose fields are `on` and `since`. The owner's decision is pending on the response shape. See [progress.md](progress.md#questions-for-the-owner).

- **Owner resolution, 13 December 2026.** The response to `PUT /api/stocktake/settings/high-to` is exactly the section 8 `HighTo` shape, `{ on, since }`. `since` is the activation time as an ISO 8601 string in UTC and is null when High TO is off. The database retains `high_to_since` and `updated_at`. This resolution supersedes the response field wording for this endpoint in section 3.1.

- **T08, Admin-created item import key.** The item input in section 3.1 has no `import_key`, while design section 5 makes `stocktake_items.import_key` a required unique nonblank column and T10 matches imports by it. T08 generates an internal `manual-<uuid>` key for Admin-created items; it is not part of any response. T10 matches CSV rows by their own `item_id`, so a repeat import never overwrites an Admin-created item.

- **T10, private CSV column names.** The tracked specifications name only `items.csv`, `suppliers.csv`, the item key (`item_id`) and `order_pack_size`, but not the remaining headers. T10 accepts the headers implied by design section 5 and the T10 plan entry. Items: `item_id` (or `import_key`), `name`, `category`, `count_unit` (or `unit`), `par`, `supplier` (supplier code or name), `purchase_price` (or `price`), optional `supplier_reference`, `notes`, `count_frequency` (or `frequency`), and ignored `order_pack_size`. Suppliers: `code`, `name`, optional `email`, `phone`, `website_url`. Extra columns are ignored and required headers are validated. The owner's private dry run must confirm these headers before the release import.

- **T10 owner-provided headers, 13 December 2026.** This replaces the provisional source header description above. The owner supplied header names only. Items: `item_id,item_name,category,count_unit,par_level,supplier_id,purchase_price,order_pack_size,is_active,supplier_reference,count_frequency,notes`. Suppliers: `supplier_id,supplier_name,contact_email,contact_phone,website_url`. The supplier ID is the import code and cross-file reference. No source rows were supplied. The private dry run and row totals remain release evidence.

- **T11, `from_last_count` provenance.** The count-line table stores `confirmed`, `counted_by` and the revision but no prefill marker, so the section 8 `from_last_count` field has no stored source. T11 derives it at read time: the line is unconfirmed, its `counted_by` is null and the item has at least one submitted count line. A save or confirm records `counted_by`, which clears the marker. This is a read-time derivation from existing rows, not a new product rule.

- **T11, order-day fields on `GET /today`.** Section 8 names `is_order_day` and `next_order_day` without a supplier, and the sources do not define which supplier's calendar they use. T11 uses the generic rule: order days are Monday and Thursday, matching the S1 "Order day" state and the default for suppliers other than Capital Linen and for No supplier. `next_order_day` is the first such day after the current Sydney date. Supplier-specific order dates remain in `SubmitResult.waiting.next_order_day`, where a supplier is known.
