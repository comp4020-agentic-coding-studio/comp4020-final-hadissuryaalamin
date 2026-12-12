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

No issues have been raised yet.
