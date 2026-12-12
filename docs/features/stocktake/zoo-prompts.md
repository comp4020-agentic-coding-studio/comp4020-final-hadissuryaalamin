# Stocktake: prompts for Zoo Code

Both prompts are meant to be pasted into a new Zoo Code task whose folder is the `epic-stocktake` worktree. Run only one Zoo Code task at a time, and run nothing else in that folder meanwhile.

## 1. Build the rest of the feature (T03 to T32)

```text
Read AGENTS.md, then the "4. Execute or fix" section of CLAUDE.md. Use Caveman for updates and Ponytail for choices.

Your job: build the rest of the Stocktake feature, tasks T03 to T32, until every task is done. Work only in this folder, on branch feat/stocktake.

Sources, in order of authority: PRD.md, system-design.md, contracts.md, plan.md, progress.md, all in docs/features/stocktake/. If two disagree, the earlier one wins. Do not edit PRD.md, system-design.md or plan.md. Do not change a rule in contracts.md; you may only append new lines under a heading "Gaps found while building" at its end.

Resume rule: open progress.md first. T01, T02a and T02b are done. Continue from the first task that is not done and whose dependencies are done. This prompt can be pasted again at any time to continue.

Order: T03, T04, T05, T06, T07, T08, T09, T10, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22a, T22b, T23, T24, T25, T26, T27, T28, T29, T30a, T30b, T31a, T31b, T32. Follow the dependencies written in each task.

For each task, in this order:
1. Set its row in progress.md to "doing".
2. Read its section in plan.md, the design sections it names, and the PRD IDs it lists. Look at the mockup PNG for any screen it builds (docs/features/stocktake/mockups/), for layout reference only.
3. Write the tests first, and watch them fail for the right reason.
4. Build it. Change only the files the task lists. A file listed under another task is off limits.
5. Run the commands the task names. Always run pnpm typecheck and pnpm test:unit. Run pnpm check:postgres whenever the task touches the database, a route or the server. Run git diff --check.
6. If a check fails, fix your own change. After two failed attempts, set the row to "blocked", write the short error in Notes, commit only progress.md, and move on to a task that does not depend on it. If none is left, stop and report.
7. Update the row in progress.md: status done, the commit hash, the checks you ran with their real results, and any deviation. Do not write "passed" unless the command exited 0.
8. Commit with git add on the task's files and progress.md only. Message: "feat(stocktake): T07 scheduling and calculations", in normal English. Never use git add -A, --no-verify or --amend.

If something in the PRD, design, contracts or plan is unclear or contradicts another part, do not guess. Add a row under "Questions for the owner" in progress.md, set the task to "blocked", and move on.

Never do these:
- git push, git merge, git rebase, or switching branches.
- Anything outside this folder.
- Supabase, Vercel or GitHub commands, or any connection to a hosted database. Use only the disposable Docker database that pnpm check:postgres starts.
- Open anything in the top-level data/ folder or docs/features/stocktake/data/. Tests use invented data only.
- Run the SQL files that enable the scheduled clean-up (T14). Only write them.
- Do any step in plan.md section 12. Those are release steps for the owner.
- Install a package, except the single Playwright development package in T31a.
- Weaken or delete an existing test.

Visual check against the mockups is skipped by the owner. Do not compare screenshots.

Keep your updates short. If your context is nearly full, finish and commit the current task, update progress.md, and stop. The owner will start a new task with this same prompt.

When T32 is done, run pnpm typecheck, pnpm test:unit, pnpm check:postgres, pnpm eval --mode replay, pnpm eval:stage3, the browser tests and git diff --check. Write the real results in verification.md and commit. Then report: one line per task with status and commit, every blocked task, every open question, and every deviation from the plan. Leave the review to the owner.
```

## 2. Fix the issues Opus raised

```text
Read AGENTS.md, then the "4. Execute or fix" section of CLAUDE.md. Use Caveman for updates and Ponytail for choices.

Fix the open issues in docs/features/stocktake/review-issues.md. Work only in this folder, on branch feat/stocktake.

For each issue whose Status is "open", highest severity first:
1. Read its Task, Requirement, Where, Problem and Verify lines. Read the PRD, design and contracts parts it points to.
2. If the problem is behavior, write a test that fails because of it.
3. Make the smallest change that fixes it. Touch only what the issue needs.
4. Run the Verify check. Then run pnpm typecheck and pnpm test:unit, and pnpm check:postgres if you touched the database, a route or the server. Run git diff --check.
5. Set Status to "fixed". Fill Fix with what changed and how you checked it, and Commit with the short hash.
6. Commit with git add on the files you changed and the issue file only. Message: "fix(stocktake): R-003 short title". One issue per commit, or one commit for a few closely related ones. Never use git add -A, --no-verify or --amend.

Rules:
- Never set an issue to "closed". Only the reviewer closes it.
- If you think an issue is wrong, set it to "disputed", write your reason in Fix, and do not change code for it.
- If the fix needs a decision the PRD, design or contracts do not make, do not guess. Set the issue to "open", add "Question:" in its Fix line, and move on.
- Do not touch issues whose Status is not "open".
- Do not push, merge, rebase or switch branches. Do not use Supabase, Vercel or GitHub, and do not open the data/ folders. Do not edit PRD.md, system-design.md, contracts.md or plan.md.

When finished, report one line per issue: ID, new status, commit hash.
```
