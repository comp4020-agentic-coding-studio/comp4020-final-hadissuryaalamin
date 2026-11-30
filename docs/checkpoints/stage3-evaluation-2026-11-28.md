# Stage 3 checkpoint: versioned category evaluation and CI

Date: 28 November 2026 (Australia/Sydney).

## Scope

Add a separate, free Stage 3 evaluation without modifying the frozen golden
set, its rubric or saved reports. The new command is `pnpm eval:stage3`.
It runs both orchestration selectors against synthetic data in a newly created
local PostgreSQL container, real business tools and local CPU SOP retrieval.
Model choices and answer text are scripted through a loopback server. No paid
provider, hosted database, external telemetry service or real Slack delivery
is used.

The starting branch was `main`, HEAD
`7424519dd0dcabab4d6fbf4a0eace477783ebab7`. A direct read of `origin/main`
matched it. Existing uncommitted Stage 3 instrumentation was preserved. No
commit, push or deployment was performed.

## Implementation

- `evals/stage3/v1.ts`: versioned eight-case SOP/refusal extension, explicit
  frozen-category mapping and answer/source rubric.
- `evals/stage3/fixture.ts`: fresh tmpfs PostgreSQL, existing migrations,
  restricted runtime role and synthetic resets that preserve shared SOP chunks.
- `evals/stage3/run_evals.ts`: both selectors, frozen 28-message reuse, new
  eight-case run, category summaries, exact reply comparison, input hashes and
  exclusive report creation. Only `--output` is supported; live mode is rejected.
- `evals/replay.ts`: optional scripted final response callback for new cases;
  omitted callbacks retain the frozen echo behavior and reset between turns.
- `evals/stage3/evals.test.ts`: eight tests covering dataset identity, rubric,
  source controls, environment restoration, replay reset and CLI boundaries.
- `package.json` and `.github/workflows/preview-checks.yml`: command and free
  evaluation step after the existing PostgreSQL/HTTP contracts.

No new dependency was needed. Frozen `golden.ts`, `fixtures.ts`, `run_evals.ts`,
Stage 1/2 cases and saved baselines remain unchanged. No application schema,
authorization, claim-confirmation or runtime business behavior changed in this
checkpoint. The [dataset README](../../evals/stage3/README.md) defines mapping,
scoring, safety boundaries and how to reproduce the run.

## Execution flow

The CLI reserves a new report path, clears inherited provider/database settings
and disables telemetry. It creates local PostgreSQL, imports synthetic business
rows and ingests the six fictional SOPs into 31 shared chunks. Each selector
runs the original 28 messages and eight new messages, resetting business state
between scenarios. The loopback server scripts SDK replies while real tools
and retrieval execute. Assertions check answers, citations, authorization,
proposals, protected rows and usage. The runner writes scores/hashes, restores
the environment and removes the disposable database.

For example, a lost-wallet question retrieves real SOP evidence and finalizes
an answer with separate source metadata. An invented chunk ID triggers the
existing answer guard. A property claim still goes through the frozen
proposal-then-confirmation sequence and exact ownership/slot checks.

## Verification

The exact `pnpm eval:stage3` command completed successfully locally:

| Category | Legacy | LangGraph |
| --- | ---: | ---: |
| database | 7/7 | 7/7 |
| claims | 14/14 | 14/14 |
| manual/SOP | 4/4 | 4/4 |
| refusal controls | 11/11 | 11/11 |
| Total | 36/36 | 36/36 |

All 36 reply pairs matched exactly. Total evaluated messages: 72. The report
records `complete: true`, `passed: true`, `paidApiCalls: 0`, `tokens: null`,
31 chunks and hashes for 70 inputs. All recorded input hashes matched the
current files when checked after execution. Dataset v1 digest:

```text
04ab37dfb315fe0de861094b41fe1008888c266da44c53699ad3de5a9c9b0824
```

Other checks passed:

- TypeScript and frozen-lockfile offline dependency verification.
- 448 unit tests in 54 files per selector, including eight new evaluation tests.
- 19 running-server SQLite HTTP/WebSocket contracts per selector, with fresh
  disposable apps. Both servers stopped afterward.
- Frozen Stage 2 SQLite replay comparison: 28/28 exact replies and contracts.
- Workflow YAML parse and comparison confirming frozen files remain unchanged.

Ignored local evidence (new paths; older reports retained):

- Final category report:
  `data/evals/stage3/evaluation-5c6ee50d-8466-4d89-85d6-511797fe5abb.json`.
- Final pnpm command log: `data/stage3-evaluation/ci-command-final.log`.
- Unit and HTTP logs: `data/stage3-evaluation/`.
- Frozen replay comparison:
  `data/evals/stage2/replay-comparison-53e41672-d89e-4ea1-88b5-10ee724a7342.json`.

The workstation initially lacked pnpm in the subprocess PATH. The final command
used the installed pinned pnpm executable through a temporary process PATH,
the existing local package store and offline dependency checking. No global
configuration changed. The workflow is configured locally; no GitHub run has
been triggered.

## Evidence limits and remaining work

Scripted choices and answer wording establish contracts, not live model
accuracy or refusal capability. Actual retrieval is exercised, but only the
small synthetic corpus and these fixed queries are covered. Timings measure
local execution and have cache/order effects; no inference or token-efficiency
comparison is supported. The Stage 1 live report remains 9 pass, 1 partial,
2 fail. No paid re-evaluation occurred.

Langfuse Cloud versus self-hosted, destination/region and external export are
still undecided. Startup still creates no telemetry provider or exporter.
Hosted ingestion, a real Langfuse UI trace/screenshot and Vercel flush acceptance
remain open. Discuss hosting and export scope before creating a service or
sending telemetry. Stage 3 is not complete yet.
