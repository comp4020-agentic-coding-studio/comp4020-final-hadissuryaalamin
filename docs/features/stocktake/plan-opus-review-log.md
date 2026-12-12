# Stocktake plan review log

**Started:** 12 December 2026

| Setting | Value |
| --- | --- |
| Planner and coordinator | Claude (Opus 5.5, as set in Claude Code) |
| Plan reviewer | Codex, using its own configured model |
| Plan | `docs/features/stocktake/plan-opus-draft.md` |
| Review limit | 5 rounds |
| Authorization | Planning and review only. Building, merging, deploying and Production changes are not authorized |

Runner output stays outside the repository.

## Round 1: REVISE

Codex CLI 0.174.0. Codex reported `gpt-6.2-sol` at high effort as its applied setting. Plan SHA-256 `27c94989…`.

Codex raised 17 findings: 5 high, 10 medium and 2 low. All were checked and accepted.

| ID | Severity | Finding | Change |
| --- | --- | --- | --- |
| ST-01 | High | An item moved to another supplier could be pending on two requests | A count removes the item's old line from every supplier's request |
| ST-02 | High | An old offline save could overwrite a delivery and reorder it | Each count line has a revision, and old saves are refused |
| ST-03 | High | Some writes did not share the lock | One lock for every write that affects counts or orders |
| ST-04 | High | Raising a lowered quantity could order the same shortage twice | Expected quantities can only be lowered |
| ST-05 | High | Roles came from the signed cookie, even for deleted users | Roles are read from the database |
| ST-06 | Medium | The quantity limit was below some valid results | Separate limits for PAR, typed and stored quantities |
| ST-07 | Medium | An existing test expects 18 tables | T03 updates it and shares role setup |
| ST-08 | Medium | Same-day corrections were not defined | Counts are regular or correction |
| ST-09 | Medium | Carried lines lost the numbers behind them | Request lines keep their own calculation |
| ST-10 | Medium | Assistant usage could open to Cleaners | It stays Admin-only |
| ST-11 | Medium | Photos expired only when someone counted | Refused after 90 days, plus a daily purge |
| ST-12 | Medium | A late thumbnail could belong to an older photo | One small image instead of two |
| ST-13 | Medium | Cut-off images could count as evidence | JPEG structure is checked to the end |
| ST-14 | Medium | SQLite cannot hold the new roles | Its checks are limited to 401, 403 and 503 |
| ST-15 | Medium | The Admin menu could flash for other roles | Pages show nothing until the role passes |
| ST-16 | Low | A fourth review result was not approved | Back to three results, with a "No PAR" note |
| ST-17 | Low | Weekend cover was missing from launch decisions | Added |

## Round 2: REVISE

Same Codex session and settings. Plan SHA-256 `b88c7dae…`. Codex raised 11 findings: 3 high and 8 medium. Ten were accepted in full and one in part.

| ID | Severity | Finding | Change |
| --- | --- | --- | --- |
| ST-18 | High | A forgotten correction could block the next day's count | It can be discarded |
| ST-19 | High | An old save could match a line that was removed and added again | Revision numbers are never reused |
| ST-20 | High | Slack and open sockets did not recheck the role | Slack checks the current role. Deleting a Cleaner closes their sockets. **In part:** the app cannot change an existing user's role, so a manual database edit applies when the socket reconnects |
| ST-21 | Medium | A correction could change requests for unrelated items | Corrections affect only their own items |
| ST-22 | Medium | A repeated submission could return a different result | The first result is saved |
| ST-23 | Medium | Evidence could appear for a change that failed | Evidence is attached by the change it supports |
| ST-24 | Medium | An interrupted upload could leave an unknown file | The record is created before the file |
| ST-25 | Medium | The photo clean-up could fall behind | It runs hourly |
| ST-26 | Medium | A shared browser could show a saved photo after sign-out | Every view rechecks the role |
| ST-27 | Medium | The clean-up job had no user to record | It is recorded as the system |
| ST-28 | Medium | A supplier with no order days could never be ordered from | At least one day is required |

## Round 3: REVISE

Same Codex session and settings. Plan SHA-256 `8f790ba1…`. Codex raised 8 findings: 1 high and 7 medium. Seven were accepted and one was partly rejected.

| ID | Severity | Finding | Change |
| --- | --- | --- | --- |
| ST-29 | High | A late submission could still use a discarded count | Discarded counts are refused |
| ST-30 | Medium | A restarted count could skip its photos | Only a date with a submitted count can have a correction |
| ST-31 | Medium | An offline entry could be paired with newer data after a reload | It keeps its original revision |
| ST-32 | Medium | Evidence could be expired or used twice | Both are refused |
| ST-33 | Medium | A saved Slack reply skipped the role check | Access is checked before every reply |
| ST-34 | Medium | Open sockets can send property IDs after a role change | **Partly rejected.** The plan's wrong description is corrected. No extra check is added, because the app cannot change roles, no page uses sockets, and Cleaners may already see this data |
| ST-35 | Medium | The order rebuild did not know each item's current supplier | Replaced by the rule in ST-36 |
| ST-36 | Medium | A newly assigned supplier might miss its next order day | The item becomes due on that day |

## Round 4: REVISE

Same Codex session and settings. Plan SHA-256 `d51426b5…`. Codex raised 6 findings: 1 high and 5 medium. Five were accepted and one was left for separate work.

| ID | Severity | Finding | Change |
| --- | --- | --- | --- |
| ST-37 | High | A badly encoded cookie can stop the server through `/ws`. This fault exists today | T01 fixes it |
| ST-38 | Medium | Reactivating a supplier did not bring its items back | They become due on its next order day |
| ST-39 | Medium | A count between order days could lose a waiting item | It keeps its place until its supplier's order day |
| ST-40 | Medium | A saved Slack reply could reach the wrong person after relinking | **Outside this plan.** It exists today and is recorded as a separate fix |
| ST-41 | Medium | A replaced item photo stayed available | It is removed in the same step |
| ST-42 | Medium | A removed or expired photo could satisfy the photo check | Only usable photos count |

## Round 5: REVISE

Same Codex session and settings. Plan SHA-256 `708b1e16…`. Codex confirmed the round 4 fixes and raised 3 medium findings. All were accepted.

| ID | Severity | Finding | Change |
| --- | --- | --- | --- |
| ST-43 | Medium | A count finished late could act on a supplier change made after its date | That item waits for the next order day |
| ST-44 | Medium | A dropped item could be received through a direct request | Only unfinished lines on incoming orders can be received or adjusted |
| ST-45 | Medium | The photo clean-up schedule was first tested in Production | It is tested in Preview first |

## Outcome

The five-round limit is reached **without an APPROVED verdict**. Codex raised 45 findings: 42 were accepted in full, 2 in part, and 1 is recorded as separate work. No high finding is open. The round 5 fixes have not been reviewed by Codex.
