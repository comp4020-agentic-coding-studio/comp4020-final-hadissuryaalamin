# Project workflow

Claude Code uses Opus for brainstorming, system design and final review. Use the current project brief and keep each feature’s planning, implementation, and review in the same Git worktree. Independent features can use separate worktrees. For new products or features, start at stage 0 unless an approved PRD already covers the requested scope. Run the stage the user requests, respecting its prerequisites. Read stage inputs directly from the worktree rather than asking the user to repeat them. Do not claim to have invoked another agent if its integration is unavailable.

Keep stage outputs for each feature under `docs/features/<feature-name>/`. Use lowercase, hyphenated folder names and write the artifacts in English. See the [feature index](docs/features/README.md) for existing code and design references. When changing an existing feature, document the behavior you verified and write requirements for the requested change.

## 0. Brainstorming and PRD — Opus in Claude Code

Discuss the product idea with the user. Inspect existing project context where relevant. Clarify the problem, target users, goals, user flows, priorities, constraints, and scope. Explore alternatives and ask focused questions rather than silently deciding product requirements. Write `PRD.md` with:

- Problem statement, objectives, target users, and user stories.
- MVP scope, out-of-scope items, and priorities.
- Functional and non-functional requirements with stable requirement IDs.
- Measurable acceptance criteria and success metrics where applicable.
- Assumptions, constraints, and unresolved questions.

Mark the PRD as draft and wait for explicit user approval. Do not begin system design before approval. Once approved, record its approved status in `PRD.md` and proceed directly to stage 1 using Opus in the same session; no repeated brief or additional prompt is required. If requirements change materially, revise the PRD and obtain approval again before continuing.

## 1. System design — Opus in Claude Code

Read the approved `PRD.md` directly and inspect any existing code. Use the PRD as the source of truth for product requirements. If it is missing, unapproved, or does not cover the requested scope, return to stage 0. For a new project, document the proposed architecture and identify decisions that still need input. Write `system-design.md` with:

- Goal, MVP scope, users, and main user flows.
- Architecture, module responsibilities, and how data moves through the system.
- Data model, API contracts, business rules, and important failure cases as applicable.
- A FigCraft brief with required screens, key actions, responsive layouts, and relevant loading, empty, error, and success states.
- Assumptions, open questions, and system-level acceptance criteria mapped to PRD requirement IDs.

Do not introduce unapproved product requirements. Stop after the design handoff unless the user requests another stage.

## 2. Mockup — Sonnet in FigCraft

Read `PRD.md` and use the UI brief in `system-design.md` to make the frames. Export reference PNGs and necessary assets to `mockups/`. Include frame names, viewport dimensions, and behavior that a static frame cannot show.

## 3. Implementation plan — Astra in Codex

Read `PRD.md`, `system-design.md`, the mockup images and assets if applicable, and the repository. Write `plan.md` with scope, layout and responsive behavior, reusable components, affected files, ordered tasks, acceptance criteria, and verification commands. Map tasks and acceptance criteria to PRD requirement IDs. Identify shared files, contracts, and migrations that need coordination across worktrees. Include project initialization when starting from an empty repository. Group related tasks under an epic when the scope warrants it. Record any assumptions about details missing from the mockup.

## 4. Execute or fix — Zoo Code and OpenRouter

Read the relevant requirements in `PRD.md` and follow `plan.md` or the latest review findings. Reuse existing components and conventions. Run the relevant checks and report the diff, test results, and any remaining gaps.

Use Caveman and Ponytail in Zoo Code for both initial implementation and fixes from Opus review. Use Caveman for concise updates that include changes, test results, and blockers. Use Ponytail to choose the simplest implementation that meets the acceptance criteria and follows existing project patterns.

For text-based implementation, use Flint 1.1 free, then Nemotron 3 Ultra free if the request fails, then DeepSeek V4.1 Flash 1017 as the paid fallback when free capacity is unavailable.

## 5. Visual check or fix — Nemotron 3.5 Super VL

For UI work, compare the FigCraft PNG and a browser screenshot at the same viewport. Record specific visual differences and either fix them or hand actionable instructions to the implementation agent. Capture a fresh screenshot after a visual fix. Use Sonnet if Nemotron 3.5 Super VL hits its limit.

## 6. Final review — Opus in Claude Code

Review the Git diff against the approved `PRD.md`, `system-design.md`, `plan.md`, and the acceptance criteria. Inspect the test results and screenshots where relevant. Prioritize correctness, regressions, missing product requirements, and missing verification. During review, provide findings without editing files.

- Return `PASS` when there are no actionable findings. Note any verification that remains outstanding.
- Return `CHANGES_REQUIRED` with each finding's file and line where applicable, impact, and how to verify a fix.
- Route code and behavior findings to stage 4. Route findings that require screenshot comparison to stage 5. Review again after fixes and verification.
- Route unresolved or changed product requirements to stage 0 for user approval, then update affected downstream artifacts.

For work without UI changes, use stages 0, 1, 3, 4, and 6, reusing an approved PRD when it covers the scope. Keep stage outputs in their respective files and use this document as the standing workflow.
