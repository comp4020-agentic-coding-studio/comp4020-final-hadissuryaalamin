# Stocktake: progress log

The worker updates this file after every task, in the same commit as the task. Status is `todo`, `doing`, `done` or `blocked`.

- **Commit:** the short hash of the commit that finished the task.
- **Checks:** which of V1 to V7 from [plan.md](plan.md) section 7 were run, and the real result. Write `failed` or `not run` when that is the truth.
- **Visual check:** skipped by the owner on 12 December 2026. Nobody compares screenshots with the mockups.
- **Notes:** deviations from the plan, files that were not in the plan, and anything the reviewer should look at first.

| Task | Title | Status | Commit | Checks | Notes |
| --- | --- | --- | --- | --- | --- |
| T01 | Freeze implementation contracts | done | 53b561d | | |
| T02a | Retire the old tables and share the PostgreSQL test setup | done | 281074a | | |
| T02b | Create the Stocktake schema | done | f9bc585 | | |
| T03 | Resolve current sessions and secure WebSocket upgrades | done | 64755eb | V1 pass, V2 62 files/512 tests pass, V3 24 tests pass, V7 clean | Also narrowed `src/assistant/routes.ts` (a T04 file) to Admin/Cleaner so the widened `Role` typechecks; T04 completes the boundary. `spec/session.test.ts` deletes users directly to avoid the parallel rank-recompute race. |
| T04 | Preserve existing feature boundaries | done | a25b29d, corrected in a61a750 and ef8327a | V1 pass, V2 64 files/551 tests pass, V3 64 integration and 34 running-server tests pass, V4 28/28 pass, V5 exact 36/36, V7 clean | The earlier note claimed the Assistant routes already used `requireRole`; that was inaccurate. a61a750 put the shared `requireRole("admin","cleaner")` on both Assistant endpoints with the application's current database identity, but live injection showed a `preHandler` guard still returned a body-parse 400 for malformed raw JSON before the role check. ef8327a moves that shared guard to a route-level `onRequest` hook after the app-level identity hook, so Storekeeper and Purchasing get 403 even for malformed JSON on both routes; allowed callers still get their 400 validation responses, and logged-out or deleted sessions still get 401. Regression tests cover malformed raw JSON on both routes in `src/assistant/routes.test.ts` and in the running-server `spec/assistant.test.ts`. The Slack worker keeps its before-model linked-Cleaner check; after fresh generation it compares the same attempt's linked Cleaner `user_id`, catching a Slack link moved to another user while the model was pending; after the awaited checkpoint it rechecks that user id before protected delivery and replaces a retained protected checkpoint with the existing not-linked reply where the lease allows. Lease, retry and telemetry behavior is unchanged. `admin-routes.ts`, `client.ts`, `tools/index.ts` already enforced Admin/Cleaner at the RunToolContext boundary, so no edit there. ST-40 remains the existing follow-up: cached replies from a prior attempt are not bound to the original recipient after relinking. |
| T05 | Replace browser role guessing and extend navigation | done | 0ae4c4c | V1 pass, V2 64 files/527 tests pass, V7 clean | Added `public/session.js` + `src/auth/browser-session.test.ts`; shell hides until `reveal()` and gains Storekeeper/Purchasing/Stocktake nav and full role labels. Stocktake pages do not exist yet, so their links point at the paths named in later tasks. V6 deferred to T31a. |
| T06 | Establish operation contracts, transactions, events and route composition | done | 36b4715, corrected in a3c0e1a | V1 pass, V2 71 files/613 tests pass, V3 68 database and 34 running-server tests pass, V7 clean | Added `integration/postgres/stocktake-contracts.test.ts` for the advisory lock, rollback, event and retry checks. Route modules own path and role tables. The 401/403/503 and image-size tests run through test routes. Feature handlers are assigned to T08 and later tasks. `buildApp` injects optional image storage. The independent review reproduced three issues, corrected in a3c0e1a with regression tests: `accountInputSchema` now validates a nonblank password without trimming, so surrounding spaces survive and hashing and login compare the same entered string (username trimming and role rules unchanged); `toStocktakeErrorBody` spreads details before the canonical `error` and `code`; `changeDetail` keeps `old`, `new` and `reason` authoritative, accepts only nonreserved extra fields, and omits `reason` when it is not given. The owner resolved the High TO contract: `PUT /api/stocktake/settings/high-to` returns exactly `{ on, since }`, while the database retains `high_to_since` and `updated_at`; T08 implements it. Group 3 starts after T06 passes review. |
| T07 | Implement scheduling and exact calculations | done | 10b4dd6 | V1 pass, V2 71 files/608 tests pass, V3 68 database and 34 running-server tests pass, V7 clean | Pure `schedule.ts` and `calculation.ts` only. Tests cover every PRD §7 example, AC-30, 0% High TO, blank versus zero, null PAR, the 25/62/88/232 synthetic history, first-count 232, missed/overdue items, AC-17 cover days, AC-23 order days, AC-25 follow-up and maximum values. |
| T08 | Implement Catalogue management and High TO | done | 170f9bb | V1 pass, V2 71 files/613 tests pass, V3 89 database and 34 running-server tests pass, V7 clean | Added `catalogue.ts`, filled `catalogue-routes.ts` and added `integration/postgres/stocktake-catalogue.test.ts` (21 tests, including route behaviour through the real `buildApp`). Item photo handlers remain for T13. `PUT /api/stocktake/settings/high-to` returns exactly `{ on, since }` while the database keeps `high_to_since` and `updated_at`. Catalogue edits write one permanent event and one audit line per real change; no-op updates write neither. Deactivating an item removes its line from the open count and leaves submitted history. Effective-supplier changes, supplier deactivation and reactivation mark pending items for follow-up without moving their pending lines. Admin-created items use an internal `manual-<uuid>` import key because the item input has no `import_key`; recorded under contracts.md "Gaps found while building". |
| T09 | Implement Stocktake account operations | done | bf02c85 | V1 pass, V2 71 files/613 tests pass, V3 101 database and 34 running-server tests pass, V7 clean | Added `accounts.ts`, filled `account-routes.ts` and added `integration/postgres/stocktake-accounts.test.ts` (12 tests). Only Storekeeper and Purchasing are accepted; both sign in through `POST /login`; no Cleaner row is created. The corrected T06 schema keeps the submitted password characters, so hashing and sign-in compare the same string, including surrounding spaces. Responses, permanent events and audit lines carry only the user id, username and role; a stdout capture test confirms no password or hash is logged. Duplicate usernames return `name_taken` and other roles return `invalid_input`. |
| T10 | Implement the private Catalogue importer | done | 17a84b5 | V1 pass, V2 72 files/625 tests pass, V3 107 database and 34 running-server tests pass, V7 clean | Added `scripts/import-stocktake.ts`, `scripts/import-stocktake.test.ts` (12 unit tests) and `integration/postgres/stocktake-import.test.ts` (6 database tests). Explicit `--items` and `--suppliers` paths, `IMPORT_DATABASE_URL` only, and a read-only `--dry-run` that reports totals without writing. All rows are validated before one transaction takes the Stocktake advisory lock and inserts only missing suppliers, categories needed by missing items, and items. Existing rows are never updated, so Admin edits survive a repeat run. Capital Linen gets order days 1–7, cover day 4 and 10%; other suppliers get days 1 and 4 with no cover; every item starts at 15% High TO with the switch off. `order_pack_size` is ignored. Reports aggregate counts and safe row/field validation locations; a database conflict is wrapped without private values. The importer writes no `stocktake_events` or audit lines because it is a private owner release script with no signed-in actor; its JSON summary is the report. The CSV header gap is recorded in contracts.md. No private CSV was opened, searched, dumped or imported, and the private release run was not performed. |
| T11 | Implement count creation, drafts, confirmation and discard | todo |  | | |
| T12 | Implement image validation and private storage transport | todo |  | | |
| T13 | Implement photo attachment, replacement and authorized reads | todo |  | | |
| T14 | Implement hourly image cleanup and scheduler authentication | todo |  | | |
| T15 | Implement pending-request rebuilding and PO allocation | todo |  | | |
| T16 | Implement count submission and exact replay | todo |  | | |
| T17 | Implement approval, dropping and rejection | todo |  | | |
| T18 | Implement confirmed reductions and evidence attachment | todo |  | | |
| T19 | Implement receipts and open-count reconciliation | todo |  | | |
| T20 | Implement request and history read models | todo |  | | |
| T21 | Build shared Stocktake browser components | todo |  | | |
| T22a | Build the S1 and S2 layout and navigation | todo |  | | |
| T22b | Add saved drafts, retry and conflicts | todo |  | | |
| T23 | Build S3–S5 photos, review and result | todo |  | | |
| T24 | Build S6 and S10 order browsing | todo |  | | |
| T25 | Build S7 and S8 Purchasing actions | todo |  | | |
| T26 | Build S9 delivery entry | todo |  | | |
| T27 | Build S11 and S12 Catalogue browsing and supplier editing | todo |  | | |
| T28 | Build S13 and S14 High TO and item editing | todo |  | | |
| T29 | Build S15 and S16 history and accounts | todo |  | | |
| T30a | Complete the route, access and regression contracts | todo |  | | |
| T30b | Prove concurrency, retries and permanent records | todo |  | | |
| T31a | Add the local browser runner | todo |  | | |
| T31b | Test the full flows and compare every screen | todo |  | | |
| T32 | Prepare operational documentation and release evidence | todo |  | | |

## Independent group verification

| Group | Implementation commits | Checks | Notes |
| --- | --- | --- | --- |
| 1 | 53b561d, 281074a, f9bc585, 64755eb, a25b29d, 0ae4c4c, a61a750, ef8327a | V1 pass, V2 551 tests pass, V3 64 database and 34 running-server tests pass, V4 28/28 pass, V5 36/36 for both legacy and LangGraph, V7 clean | Verified on 13 December 2026 with disposable loopback PostgreSQL and synthetic fixtures. T05 functional browser coverage remains scheduled for T31a. |
| 2 | 36b4715, 10b4dd6, a3c0e1a | V1 pass, V2 613 tests pass, V3 68 database and 34 running-server tests pass, V7 clean | Independently verified on 13 December 2026 with disposable loopback PostgreSQL and synthetic fixtures. The owner's High TO response decision resolved the earlier pause. Reviewed the T06 corrections and their regression tests after the second attempt. T06 and T07 both pass. |

## Questions for the owner

Add a line here when the PRD, system design, contracts or plan are unclear or disagree. Do not guess. Write the task, what is unclear and the choices you see, then stop that task. Do not edit the PRD, the system design or the plan to settle it.

| Task | Question | Choices seen | Answer |
| --- | --- | --- | --- |
| T06, T08 | What is the exact success response for `PUT /api/stocktake/settings/high-to`? Contracts §3.1 requires `high_to_since` and `updated_at`. §8 maps the same endpoint to the exact `HighTo` type, which contains `on` and `since`. | Use the §8 `HighTo` shape, or approve a separate endpoint response with the timestamps and specify whether it also includes `since`. | The owner approved the exact §8 response `{ on, since }` on 13 December 2026. The timestamps remain stored in the database. |
