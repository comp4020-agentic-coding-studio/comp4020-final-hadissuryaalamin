# Project workflow

Use one primary harness, such as Claude Code or Codex, for the full workflow
in one session. The primary harness owns the worktree, decisions, verification,
and handoffs. It can delegate bounded tasks through a swarm, subagents, or CLI
tools. Verify delegated results in the same worktree. Independent features can
use separate worktrees. Report any required model or preset that is unavailable.

Keep feature artifacts in English under `docs/features/<feature-name>/` using
lowercase, hyphenated directory names. Read the existing artifacts and code
before asking the user for context. See the [feature index](docs/features/README.md)
for existing designs and [AGENTS.md](AGENTS.md) for repository conventions and
verification commands.

When the user requests one step, honor that scope and its prerequisites. For
end-to-end work, continue through all applicable steps in the same session.
Pause for requirement approval as described below or when a blocker needs the
user's input.

## Executor gate

Steps 1, 3, 4, 5, 6 and 7 name a model, a preset or a tool. A named executor is
a requirement, not a preference. No step may start on a substitute.

1. **Prove it first, and prove the model.** `config/workflow-executors.json`
   lists the models allowed for each step. Before a step starts, run
   `node scripts/workflow-preflight.ts <step> [--model <id>] --record <feature>`.
   It makes one real call and judges the model that actually answered: a
   preset step passes only if the model behind the preset is on the list, and a
   session step passes only if the active session's own model id (give it with
   `--model`) is on the list. A step with no allowed model is unpinned and
   fails until the user pins one. Each verdict is written to
   `execution-log.md`. Reading a config file or guessing is not proof.
2. **Stop if it fails.** If the call fails, or the executor cannot be reached
   from the primary harness, stop and ask the user before doing any of the
   step's work. This applies to every agent in the session, including
   subagents and swarm workers. Do not switch to a different model, tool or
   renderer on your own, and do not report the gap only after the work is done.
3. **Substitute only with approval.** If the user approves a substitute, write
   it to `docs/features/<feature-name>/execution-log.md` before the work starts.
   The entry gives the step, the required executor, the substitute, the reason,
   and the user's approval with its date.
4. **Record who did the work.** Each task in `execution-log.md` lists the
   executor that produced it. Each commit for that task ends with an
   `Executor:` line, for example `Executor: openrouter @preset/coding-execute`.
5. **Review enforces it.** The final review (step 7) returns
   `CHANGES_REQUIRED` for any step whose executor differs from the requirement
   and has no recorded approval.

Step 5 runs only through `scripts/run-executor.ts`, which repeats this check
and refuses to start on a failure. Do not launch a delegate any other way.

Keep secrets such as `openrouter.env` out of the repository, the chat and the
logs. Scripts and agents check that a key is present and that a call works,
and never print its value.

## 1. Brainstorming and PRD

Use Opus when available. Clarify the problem, users, goals, flows, scope,
priorities, and constraints. Use a new `PRD.md` for a feature with its own scope.
Record small additions and fixes in the parent feature's PRD. For a bug fix,
link the existing requirement and record the expected behavior and the defect.

Give requirements stable IDs and testable acceptance criteria. Include scope,
out-of-scope items, assumptions, and open questions where they matter.

Draft a new PRD or proposed requirement changes, then send the user a short
report covering three points.

- What will be added or changed.
- How it will affect users and existing behavior.
- What risks or trade-offs it introduces.

Wait for explicit approval before designing or implementing the proposed
behavior. Record the approval in the PRD, then continue in the same session.
Fixes that restore already approved behavior can proceed after being recorded.

## 2. System design

Use Opus when available. Create or update `system-design.md` for a new feature
or a change that affects architecture, data, or APIs. Use the approved PRD and
inspect the existing implementation. Describe module responsibilities, data
flow, contracts, business rules, and failure cases as applicable. Map design
decisions and verification to the relevant requirement IDs. Include a FigCraft
brief when step 3 applies.

## 3. Mockup

Create new FigCraft mockups for new screens, new flows, or major layout
changes. Use Sonnet or a comparable model such as Neon in Gravity. Keep the
existing visual style by reusing components, typography, colors, and spacing.
Use existing design references for small UI adjustments.

Export reference PNGs and necessary assets to `mockups/`. Name the frames,
record viewport sizes, and document interactions and relevant loading, empty,
error, and success states.

## 4. Implementation plan

Use Opus or Carbon. Read the PRD, applicable design and mockups, and the
repository. Write `plan.md` once for the initial implementation. List affected
files, ordered tasks, acceptance criteria, and verification commands. Map tasks
to requirement IDs and identify shared contracts or migrations that need
coordination. Scale the plan to the change.

Start execution when the plan is ready. Keep the initial plan unchanged once
execution starts. Use the review issue log and a separate fix plan for work
raised by review.

## 5. Execution

Use the OpenRouter preset `@preset/coding-execute` for initial implementation
and fixes.
Follow `plan.md` for initial work and the issue-linked fix plan for review
fixes. Reuse existing components and conventions. Run the relevant checks and
report the changes, test results, and blockers. Use Caveman for concise updates
and Ponytail for simple implementation where those skills are available.

## 6. Visual review

For UI changes, use the OpenRouter preset `@preset/ui-design-review`. Compare
browser screenshots against the FigCraft PNGs or existing design references at
matching viewports. Record actionable differences, fix them through step 5,
and capture fresh screenshots to verify the fixes. Skip this step for work
without UI changes.

## 7. Final review and merge

Open a Draft Pull Request after execution and any applicable visual review.
Use Opus or Carbon to review the PR diff against the approved requirements,
applicable design and mockups, and acceptance criteria. Check for correctness,
regressions, and missing verification. Record findings during review and make
code changes through step 5.

- Return `CHANGES_REQUIRED` when there are actionable findings. Add each finding
  to `review-issues.md` with a stable ID, location, impact, and a verification
  step. Keep previous entries as a record.
- Keep a separate `fix-plan.md`. For each review round, add the issue IDs,
  intended fixes, and checks. Execute the fixes, record them in the issue log,
  and repeat visual review where affected. Commit the log and plan updates
  with the fixes, push to the same PR, and review the updated diff.
- If a finding requires new or changed product behavior, return to step 1 for
  approval. Update the affected design, mockups, and fix plan before
  implementing the newly approved behavior.
- When the latest PR diff has no actionable findings, record `PASS`, the
  reviewed commit, verified issue closures, and check results in the PR
  review. This keeps the reviewed commit as the merge candidate.

Mark the PR ready after final review passes and applicable verification is
complete. Merge automatically once the latest PR commit has a `PASS`, all
findings for that PR are closed, CI checks are green, and GitHub's required
approvals and branch protection rules are satisfied. Recheck the affected
items if the PR changes after review. Report the specific blocker if the merge
cannot proceed.

### Post-merge cleanup

After GitHub reports the PR as merged, clean up its feature branch and
worktree in the same session.

1. Check the local and remote branch tips against the merged PR's final head.
   Use the PR's merge record to verify squash or rebase merges. Preserve any
   branch or worktree with commits or edits outside the merged PR and report
   what remains. Preserve needed local data before removing a worktree.
2. Remove a dedicated worktree only after verifying its changes are in the PR
   or preserved. If the feature used the primary checkout, switch it back to
   the PR's base branch and fast-forward it when clean.
3. Delete a local or remote feature branch only when its tip still matches the
   merged PR head and no worktree needs it. Prune its stale remote-tracking
   ref and verify the remaining worktrees. Include the merge and cleanup
   results in the final report.
