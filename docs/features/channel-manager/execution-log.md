# Channel Manager: execution log

Records who ran each step and task, and every approved or unapproved deviation from the required executor in [CLAUDE.md](../../../CLAUDE.md) ("Executor gate").

## Deviations

| ID | Step | Required executor | Actual executor | Reason | Approved by the user |
| --- | --- | --- | --- | --- | --- |
| D-001 | 3 Mockup | Sonnet or a comparable model through FigCraft | First run: Carbon in Antigravity, HTML and Playwright renders instead of FigCraft | Antigravity had no connection to Claude Code, so it could not select Sonnet or Neon | No. The renders were deleted and the mockup was rebuilt in FigCraft on 15 December 2026 |
| D-002 | 3 Mockup (revisions) | Sonnet or a comparable model through FigCraft | Claude Sonnet 5.5 in Claude Code, driving the live FigCraft app | Meets the requirement | Not needed |
| D-003 | 5 Execution | OpenRouter preset `@preset/coding-execute` | Claude Sonnet 5.5 in Claude Code (T01 to T04) | The preset was never tried. It was assumed to be unavailable without a check | No. Raised by the user on 16 December 2026. The route was proven the same day (preflight 5 PASS, Codex through the preset), so T05 onward uses it |
| D-004 | 5 Execution (harness) | The active harness, Claude Code, as the primary harness | Codex was chosen to reach the preset without asking | The harness change was an unchecked assumption | No. The user objected on 16 December 2026 and Codex was dropped before it changed any file. The wrapper now runs Claude Code headless against OpenRouter |
| D-005 | 5 Execution (model) | A model pinned for the preset in `config/workflow-executors.json` | The T05 run started while the preset was unpinned. It resolved to `recursive/flint-v1.1:free`, and `OPENROUTER_MODEL` in the env file names a different model | The check only proved the preset answered, not which model | Yes, 16 December 2026: the user chose `@preset/coding-execute` for execution and `@preset/ui-design-review` for visual checks, both owned by the user in OpenRouter. Any model behind them is allowed and the answering model is recorded |

## Tasks

| Task | Executor | Commit | Notes |
| --- | --- | --- | --- |
| T01 | Claude Sonnet 5.5 (D-003) | 8071907 | `frontdesk` role. The migration already existed |
| T02 | Claude Sonnet 5.5 (D-003) | 84a4fdb | Types, errors, lock, events |
| T03 | Claude Sonnet 5.5 (D-003) | c61b9f0 | Availability and range compaction |
| T04 | Claude Sonnet 5.5 (D-003) | ff43a2d | Channex client and sync authentication |
| T05 | OpenRouter @preset/coding-execute through headless Claude Code (scripts/run-executor.ts), reviewed by Claude Sonnet 5.5 | 59a27e3 | Two runs: the first had five defects found in review, the second fixed them. Answering model recorded in the step check table |
| T06 | OpenRouter @preset/coding-execute through headless Claude Code, reviewed by Claude Sonnet 5.5 | see git log | Two runs: seven defects found in review, fixed in the second |
| T07 | OpenRouter @preset/coding-execute through headless Claude Code, reviewed by Claude Sonnet 5.5 | see git log | Two runs: invalid upsert SQL and a flaky T05 test found in review |
| T08 | OpenRouter @preset/coding-execute through headless Claude Code, reviewed by Claude Sonnet 5.5 | see git log | One run, no defects found in review |
| T09a | OpenRouter @preset/coding-execute through headless Claude Code, reviewed by Claude Sonnet 5.5 | see git log | T09 is split into a to d (shell and shared helpers, Bookings, Calendar, Properties and Accounts). Two runs: a shell regression found in review |
| T09b | OpenRouter @preset/coding-execute through headless Claude Code, reviewed by Claude Sonnet 5.5 | ff26766 | Two runs: lost focus while typing, wrong table semantics and a dead switch found in review |
| T09c | OpenRouter @preset/coding-execute through headless Claude Code, reviewed by Claude Sonnet 5.5 | 5822338 | Two runs: a block edit that would shorten blocks and wiped form values found in review |
| T09d | OpenRouter @preset/coding-execute through headless Claude Code, reviewed by Claude Sonnet 5.5 | see git log | Two runs: lost password, unchecked iframe address and lost focus found in review |
| T10a | OpenRouter @preset/coding-execute through headless Claude Code, reviewed by Claude Sonnet 5.5 | see git log | Two runs. First hit the turn limit with 12 failing tests; fix run corrected tests. Real bug proven by 9 bookings tests: new booking left property_id unset in conflict evaluation (bookings.ts) |
| T10b | OpenRouter @preset/coding-execute through headless Claude Code, reviewed by Claude Sonnet 5.5 | see git log | Running-server contract suite `spec/channel-manager.test.ts` plus frontdesk boundary checks in the stocktake, assistant, realtime and session specs. No production code changed |
| T11 | Checks run by Claude Sonnet 5.5; visual review by OpenRouter @preset/ui-design-review; fixes by @preset/coding-execute | see git log | Step 6 found 7 actionable differences (bare headers, bare filter row, calendar controls placement and one-row range nav at 390, short mobile tab label, stat card casing, tile date casing). Round 2 of the review (preset) confirmed all 7 fixed and found 3 more real ones (tab style, select chevron and clipped search placeholder, pill casing), fixed and re-captured. Left on purpose: Accounts Status column, Properties 390 button layout. Shell-wide differences recorded in mockups/README.md |

## Decisions recorded outside the plan

- 16 December 2026: Booking detail is a drawer on desktop and a full screen on a phone. Connected counts only properties linked to Channex. See [mockups/README.md](mockups/README.md).
- 16 December 2026: Step 7 final review runs in a headless Claude Code CLI session on `--model opus` (answered as `claude-opus-5-5`), delegated by the primary session, which runs on Sonnet 5.5. The user asked for this on 16 December 2026 and approved it. The review is read-only; fixes still go through step 5. Update: the review ran as a Claude Code subagent (`model: opus`, answered as `claude-opus-5-5`) inside the primary session at the user's request, not as a separate CLI session.

## Step checks

Verified by `scripts/workflow-preflight.ts` before the step started.

| Date | Step | Required | Model that answered | Result |
| --- | --- | --- | --- | --- |
| 2026-12-15 19:44 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-15 19:44 | 6 Visual review | @preset/ui-design-review (*) | nvidia/nemotron-3.5-super-vl:free | PASS |
| 2026-12-15 20:59 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-15 22:00 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-15 22:39 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-15 23:13 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-15 23:45 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-16 00:38 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-16 01:04 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-16 02:04 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-16 03:11 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-16 04:08 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-16 04:37 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-16 04:41 | 6 Visual review | @preset/ui-design-review (*) | nvidia/nemotron-3.5-super-vl:free | PASS |
| 2026-12-16 04:49 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-16 04:59 | 7 Final review and merge | claude-opus-* | claude-sonnet-5-5 | FAIL |
| 2026-12-16 05:07 | 6 Visual review | @preset/ui-design-review (*) | nvidia/nemotron-3.5-super-vl:free | PASS |
| 2026-12-16 05:11 | 5 Execution | @preset/coding-execute (*) | recursive/flint-v1.1:free | PASS |
| 2026-12-16 05:43 | 7 Final review and merge | claude-opus-* | claude-opus-5-5 | PASS |
