# Channel Manager fix plan

Separate from `plan.md`, which stays unchanged. Each round lists issue IDs, intended fixes and checks. Fixes run through step 5 (`@preset/coding-execute`) and are reviewed by the primary session.

## Round 1 (from review-issues.md, round 1)

Issues: R-001, R-002, R-003, R-004, R-005, R-006, R-007, R-008, R-010.

Not in this round: R-009 (needs a product decision), R-011 and R-012 (need the user's decision on the process record).

| ID | Intended fix | Check |
| --- | --- | --- |
| R-001 | Track the ACK per revision, not per booking: an older revision that is stored in `seen_revision_ids` but not yet acknowledged is acknowledged, and a later revision's ACK never hides another revision's failed ACK. | Integration tests for both cases in the review; `client.acked` contains every processed revision id. |
| R-002 | Keep pending state per kind of push (availability, restrictions) or clear the flag only when every pending push succeeds; a partial success must not clear the other kind. | Integration test from the review. |
| R-003 | When `registerWebhook` fails after connect, still schedule or run the full push and mark `ari_sync_pending` so the recovery sync retries. | Integration test from the review. |
| R-004 | Add a scheduler SQL script like the Stocktake one and a guide entry for `/api/internal/channel-manager/sync` (secret, signature, cadence). | grep finds both. |
| R-005 | `text-transform: none` on the three components. | Browser test on computed style; fresh screenshots of CM1 and CM4. |
| R-006 | Recompute the booking conflict flag when a block is deleted or edited. | Integration test from the review. |
| R-007 | Take guest name and OTA reservation code from a modified revision. | Unit test from the review. |
| R-008 | One `ignored-revision` event per unknown revision id. | Integration test from the review. |
| R-010 | Send ISO 8601 timestamps to the browser. | Test from the review. |

Checks after the round: `pnpm typecheck`, `pnpm test:unit`, `pnpm check:postgres`, then a repeat review of the updated diff.
