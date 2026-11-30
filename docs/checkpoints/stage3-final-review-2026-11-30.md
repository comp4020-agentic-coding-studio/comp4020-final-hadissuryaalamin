# Stage 3 checkpoint: final local review and CI preparation

Date: 30 November 2026 (Australia/Sydney).

## Result and scope

Stage 3 is ready for a review-branch publication and an actual GitHub CI run,
subject to the owner's explicit push instruction. Local checks passed using
the repository's pinned Node 24.21.0 and pnpm 11.9.0. No GitHub run, branch
creation, commit, push, merge, deployment or Production configuration mutation
was performed.

Local `main` HEAD and a direct `origin/main` read both resolved to
`7424519dd0dcabab4d6fbf4a0eace477783ebab7`. Previous uncommitted Stage 3
changes were preserved. Frozen `v1.0` still resolves to
`fcada1f5129d3d4b60697dbc3a7e5639b365b138`.

## Findings and changes

1. **CI selector coverage was implicit.** Unit/compiled-runtime and
   PostgreSQL/HTTP steps now explicitly run once with `legacy` and once with
   `langgraph`. The category evaluation runs once and already checks both.
   CI disables telemetry and LangSmith tracing, with no Production, Langfuse
   or paid model credentials supplied.
2. **CI reports were ephemeral.** Only `data/evals/stage3/*.json` is now
   preserved as the `stage3-scripted-evaluation` artifact for seven days.
   Available reports are retained on failure; an earlier failure may leave no
   report. Env files, Cloud debug receipts and database connection files are
   outside that upload path.
3. **A non-main push could create an unapproved Vercel Preview.** The planned
   branch `stage3-evaluation-langfuse` is now disabled in `vercel.json` alongside
   the existing disabled `main`. The check workflow accepts pushes to that
   review branch, plus its existing PR/manual triggers. No live hosting API or
   project setting was changed.
4. **Action refs were mutable tags.** Checkout v7, mise-action v4 and
   upload-artifact v7 are pinned to official tag commit SHAs verified during
   review. Read-only contents permission and checkout's
   `persist-credentials: false` remain in place.
5. **Legacy Fly remains a main-publication constraint.** The old
   `.github/workflows/checks.yml` can deploy Fly when the repository is public,
   not a template, and the ref is `main`. It is unchanged here. The planned
   review-branch push does not match its main-only push trigger. Do not
   push/merge `main` or dispatch that old workflow there until its Fly path is
   explicitly reviewed/retired. Use the dedicated Stage 3 check workflow.

The replay helper comment now distinguishes frozen tool-result echoes from
the scripted SOP extension. ADR 0011's original decision heading is explicitly
dated as the foundation decision. This review changes no application behavior,
database schema, authorization or claim-confirmation rules.

## Reviewed runtime boundaries

- An explicit flag, exact Tokyo URL and both project keys are required for
  the isolated Cloud provider. Credentials alone do not enable export.
- Ordinary traces use allowlisted metadata, numeric evidence/usage and fixed
  outcome summaries. No global provider or automatic HTTP/database tracing is
  registered. Raw graph state, credentials and exceptions remain excluded.
- Detailed IO requires the smoke command's explicit capability and a trusted
  synthetic root. Application startup has no raw-capture env switch. Snapshot
  failure cannot skip or replay business work.
- Existing typed tool results and after-commit behavior determine claim
  outcomes. Slack retries reuse the saved reply; telemetry failures cannot
  requeue a committed action or create extra model/usage writes.
- Web background flush, worker outer-finally flush and owner-only shutdown are
  bounded. Actual Vercel termination/flush behavior remains unverified.
- Evaluation owns a newly created loopback PostgreSQL fixture and restricted
  role. It accepts neither an external database target nor live mode, restores
  its environment, and uses a loopback scripted model.
- Frozen cases/rubric/fixtures and Stage 1/2 reports remain unchanged.
  Scripted results establish contracts, not live model accuracy.

## Local CI rehearsal

Process-local PATH selected the already-installed pinned tools; no global
configuration changed. Dependency verification used the existing offline store
with a frozen lockfile and scripts disabled. This is not a fresh Linux install
or a GitHub-hosted execution.

| Check | Result |
| --- | --- |
| Frozen-lockfile offline dependency verification | Passed |
| TypeScript | Passed |
| Unit/compiled runtime, each selector | 477/477 in 57 files |
| PostgreSQL integration, each selector | 43/43 |
| PostgreSQL-backed HTTP/WebSocket, each selector | 19/19 |
| Frozen PostgreSQL replay, each selector | 28/28 |
| Stage 3 categories, each selector | Database 7/7, claims 14/14, manual 4/4, refusal 11/11 |
| Exact reply agreement | 36/36 |
| Process evidence | Three accepted reflection files; nine commit citations resolve |
| Workflow assertions | Selectors, pins, artifact scope, permissions and deployment guards passed |
| Candidate changed-file scan | No actual private Langfuse key matches |
| Frozen-file / whitespace checks | Passed |

Temporary PostgreSQL containers and HTTP apps were stopped. No external
telemetry or paid model call was made by this rehearsal. The earlier detailed
Cloud demo remains available under its owner-approved scope.

Ignored evidence:

- Install, typecheck, unit, PostgreSQL/HTTP, process and workflow logs:
  `data/archive/stage3-final-review/`.
- Category report:
  `data/evals/stage3/evaluation-b8129bd4-7707-4520-a1d3-739d233f4575.json`.
- PostgreSQL replay reports:
  `data/evals/postgres-replay-legacy-9c561dd5-43fa-4495-9b0a-5fb3bbcc230f.json`
  and `data/evals/postgres-replay-langgraph-3c4b8c12-75dc-4a93-86ff-6fabdfd513d9.json`.
- PostgreSQL/HTTP JSON reports:
  `data/postgres-tests/e0cb0525-aa71-4f3b-b4d0-d7a6a9008c0d/` and
  `data/postgres-tests/5aa4b8e2-1568-47fb-8a6d-1f03a6016322/`.
- Candidate-file hashes and private-key scan manifests:
  `data/archive/stage3-final-review/`.

## Proposed publication for approval

- Branch: `stage3-evaluation-langfuse`.
- Commit subject: `Add opt-in Langfuse tracing and versioned Stage 3 evaluations`.
- Include reviewed code, tests, dataset, docs, the original synthetic screenshot,
  CI workflow and branch deployment guard. Exclude all ignored credentials,
  private Cloud links and generated data/test files.
- After explicit authorization: create the branch, commit the reviewed files,
  push only that branch to `origin`, then monitor **StayCrewV2 Preview checks**.
  Inspect its `stage3-scripted-evaluation` artifact and record actual GitHub
  results. Do not merge or deploy as part of that step.

The original owner-provided screenshot satisfies the single existing screenshot
requirement. The newer readable/detailed UI has API verification but no
separate visual review. GitHub execution, fresh hosted installation and
Production tracing/lifecycle acceptance remain open. No complete Stage 3
rollout claim is made. The historical live result remains 9 pass, 1 partial,
2 fail; no paid re-evaluation occurred.

## Sources checked during review

[Vercel branch controls](https://vercel.com/docs/project-configuration/git-configuration)
document that unspecified branches default to enabled and an explicit branch
false prevents automatic Git deployment. Official action definitions were
checked for [checkout v7](https://github.com/actions/checkout/blob/v7/action.yml),
[mise-action v4](https://github.com/jdx/mise-action/blob/v4/action.yml) and
[upload-artifact v7](https://github.com/actions/upload-artifact/blob/v7/action.yml).
Exact refs were resolved with read-only `git ls-remote`.
