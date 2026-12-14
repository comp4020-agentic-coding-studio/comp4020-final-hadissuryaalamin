# Stocktake plan: review of Astra's first version

**First result:** CHANGES_REQUIRED
**Reviewed:** 12 December 2026, by Opus
**Plan reviewed:** Astra's first version (`gpt-6-astra`, high effort), now at [plan.md](plan.md) with the changes below

Codex reached its usage limit before Astra could revise the plan. With the owner's approval, Opus applied all seven changes and the settled answers on 12 December 2026. Opus also split T02, T22, T30 and T31 into parts and added requirement IDs that the coverage table listed but the tasks left out.

**Not yet done:** nobody other than Opus has checked these edits. Codex expects to be available again on 15 December 2026 at 2:24 PM.

## Settled questions

- Q3: section 6 of the design stands. The contradicting line in section 12 is corrected. Mockup copy that says a quantity is cleared is superseded.
- Q4: stale saves are refused with line_changed. The design's failure table is corrected.
- Q5: GET /today returns addable_items. See the design's API table.
- Q6: latest_request_id may be null, with the behaviour you recommended.
- Q7: the owner decided that the No supplier list is read-only for Purchasing. No Approve, Drop or Reject controls; the mockup's controls are superseded. See FR-22 and design section 6.
Remove these from the open questions, remove the "Q resolved" dependencies from the tasks, and replace them with one short "Settled during review" list. Q1, Q2, Q8 and Q9 stay open. T01 then needs no owner answers.

## Changes needed

1. The base branch is missing. The work builds on refactor/feature-structure at commit b971f5d, which introduced src/features/. It is not merged into main. State it in the setup section, and say it must be merged first or the Stocktake pull request must be stacked on it. docs/technical-overview.md has an uncommitted edit that does not belong to this work.
2. The owner confirmed on 12 December 2026 that the nine old tables hold only test data, and approved dropping them with no data backup and no further approval. Remove the export, restore-proof and second-approval requirements for those nine tables from section 12, T32 and anywhere else they appear. Keep the exact drop list, no CASCADE, the row-count check, and the warning that the drop is permanent. Deploying to Production and other hosted changes still need approval. A normal private export of the rest of the schema before the migration remains sensible because real accounts and properties are there.
3. scripts/test-postgres.ts truncates users with CASCADE before the HTTP run. stocktake_settings.updated_by references users, so a seeded settings row would disappear. Require code to treat a missing settings row as High TO off and to write it with an upsert, and do not seed the row. Put this in T02 and T08, with a test.
4. T10 does not say which connection the importer uses. Follow the existing import script's IMPORT_DATABASE_URL, and add a --dry-run that validates and reports totals without writing.
5. T31's runner should also have a mode that keeps the synthetic local app running and prints one login per role, because workflow stage 5 needs a live page to compare with the PNGs.
6. T31 adds a browser-test package. Say plainly that this is the plan's only new dependency, why the existing jsdom tests are not enough, and that it is development-only.
7. Some tasks are large for smaller coding models. Split T02 into the drop migration with shared test setup, and the new schema. Split any other task you judge cannot be finished and reviewed in one go. Renumber consistently in every table.
