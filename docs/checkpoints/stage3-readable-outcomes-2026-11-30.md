# Stage 3 checkpoint: readable business and delivery outcomes

Date: 30 November 2026 (Australia/Sydney).

## Problem and result

The initial Cloud demo proved ingestion and nesting, but generic `tool` nodes
and undefined Preview fields did not tell the owner whether a claim succeeded.
`status: completed` only established that dispatch returned normally. It could
also accompany a refused claim.

New executions now display approved outcome labels in Tree and generated
outcome objects in Preview Output. Raw inputs, model replies, tool payloads,
credentials, proposal descriptions and account/property identifiers remain
excluded. Historical traces and the original screenshot are unchanged.

The new demonstration uses the actual durable worker and a fake Slack sender:
proposal succeeds, confirmation commits the claim, delivery fails deliberately,
and retry sends the saved reply without another assistant/tool/model execution.
No real Slack message or paid model call is made.

## Implementation

- `src/assistant/telemetry.ts`: a closed outcome/scenario allowlist maps to
  constant node labels and generated Output objects. Caller-provided raw
  input/output fields are still stripped. Existing explicit parent/provider,
  token and lifecycle behavior remains unchanged.
- `src/assistant/tools.ts`: claim proposal/confirmation outcomes come from
  existing validation branches and typed business results, never response-text
  matching. Internal callbacks collect outcomes without changing public tool
  results. Successful PostgreSQL claims use the existing after-commit hook;
  the tool scope publishes the outcome only after dispatch returns. A rolled
  back transaction cannot publish `claim_created`.
- `src/slack/worker.ts`: delivery records `delivered` or `delivery_failed`
  based on the sender's return/throw. Queue retry, checkpoint and business
  behavior is unchanged.
- `scripts/trace-stage3.ts`: the synthetic wrapper checks the real worker's
  proposal, failed confirmation delivery, stored-reply retry, final ownership,
  pending proposal removal and usage count for both selectors.

This checkpoint adds no dependencies, schema changes, business rules or
authorization changes. The starting `main` HEAD and directly verified
`origin/main` both remained `7424519dd0dcabab4d6fbf4a0eace477783ebab7`.
Previous uncommitted Stage 3 changes were preserved. No commit, push,
deployment or Production setting was changed.

## Verification

| Check | Result |
| --- | --- |
| TypeScript | Passed |
| Unit tests | 469/469 in 56 files per selector |
| SQLite HTTP/WebSocket contracts | 19/19 per selector |
| Real PostgreSQL outcome checks | Commit label matches persisted claim; rollback restores proposal/picks and publishes no `claim_created` |
| Stage 3 category evaluation | Database 7/7, claims 14/14, manual 4/4, refusal 11/11 per selector; 36/36 exact reply pairs |
| Langfuse transport | Both synthetic traces accepted |
| Observations API v2 read-back | Both complete 17-observation trees verified |

Ten new unit tests cover positive proposal/claim distinction, claim validation
refusals, confirmation race, unavailable captured proposal, role rejection and
safe summary generation. Existing send-failure tests still check unchanged
model calls, usage, citations and exact saved reply reuse. Span classification
in those tests was updated to account for human-readable delivery names;
the assertions were retained.

The first category attempt found the local Docker engine stopped. The installed
Docker Desktop was started in the background, then fresh disposable tests ran
successfully. Failed setup evidence was retained. Both test containers and
HTTP apps were stopped. Docker Desktop itself remains running.

Cloud read-back found, per selector:

- One `proposal_created`, one `claim_created`, one `scenario_verified`.
- Three worker attempts: proposal, confirmation, and confirmation retry.
- One intentionally failed delivery and two successful simulated deliveries.
- Four model generations and exactly one claim execution.
- Retry attempt 2 with `reusedReply: true` and no assistant/model child.
- Empty raw inputs, no identity fields, and only approved generated Output keys
  (`outcome`, and optional `scenario`). No credentials or conversation content
  appeared in returned observation data.

The failed delivery and its parent job correctly have ERROR level. The outer
`Demo assertions passed` node means the expected failure-and-recovery assertions
passed; it does not claim every child operation succeeded.

## Evidence and reading guide

The [local Langfuse guide](../guides/local-langfuse.md#reading-the-new-trace) shows the
exact expected tree and which node/Preview fields to inspect. Private trace
URLs and IDs remain in ignored receipts, not repository documentation.

New ignored artifacts, with earlier evidence preserved:

- `data/stage3-cloud/smoke-8d64c9ea-9c99-4c8a-9a2f-96f099d1b789.json`.
- `data/stage3-outcomes/cloud-review-346de8a2-dfbf-4deb-8c77-3508fe6006f9.json`.
- `data/stage3-outcomes/postgres-outcomes-2f5dfa20-8cff-4618-abb1-6799804fefa2.json`.
- `data/evals/stage3/evaluation-8242f4fc-9621-4f0f-875c-9335adc0ee65.json`.
- Test, HTTP, Cloud and category logs under `data/stage3-outcomes/`.

The frozen dataset, rubric, fixtures and Stage 1/2 reports were not changed.
The last historical live model result remains 9 pass, 1 partial, 2 fail.

## Limits

Cloud API read-back verifies these new labels/outputs, but their browser UI has
not yet been visually reviewed. The README screenshot remains the original
28 November connectivity example. Claim outcome summaries currently cover the
claim flow, not every admin/release/read-only branch. When a caller wraps a tool
inside a longer outer transaction, the ended tool span may omit the outcome
rather than prematurely claim a commit; the normal assistant confirmation
transaction completes inside the tool and was verified here.

Delivery status describes the send call, not human receipt. The demo sender is
fake, and the observed ERROR is deliberately injected. This is not a report of
a Production failure. These results do not establish live model quality,
real Slack delivery, Vercel termination/flush behavior or permanent telemetry
durability. Actual GitHub CI execution and any Production rollout remain
separate work requiring the owner's instructions.
