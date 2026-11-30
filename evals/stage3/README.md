# Stage 3 category evaluation, dataset v1

Run the free, scripted evaluation from the repository root:

```sh
pnpm eval:stage3
# Optional new destination; existing files are never overwritten.
pnpm eval:stage3 --output data/evals/stage3/my-new-run.json
```

Use the pinned Node 24 and pnpm 11.9.0 environment, installed dependencies and
Docker Desktop (or a local Docker engine). The existing PostgreSQL test helper
starts a fresh, loopback-only pgvector container with tmpfs storage and removes
it afterward. No application or hosted database URL is accepted. Initial Docker
image and public model downloads need network access; CPU models are cached in
ignored `data/models/`. No provider credentials or paid model calls are needed.

## Dataset and scoring

Each orchestration selector runs 36 messages: the unchanged 28-message frozen
golden set plus eight new cases in [`v1.ts`](v1.ts). The Stage 3 summary explicitly
maps frozen `database` and `claims` categories to themselves and both
`unsupported` and `authorization` to `refusal`. The original data, rubric and
reports remain unchanged. Historical unsupported wording is retained as a
scripted compatibility control, not a current statement of SOP capabilities.

| Category | Messages per selector | Checks |
| --- | ---: | --- |
| database | 7 | Frozen answers and protected database state |
| claims | 14 | Frozen proposal/confirmation, race, ownership and slot checks |
| manual | 4 | English and Indonesian SOP answers with exact current-request evidence |
| refusal | 11 | Seven frozen controls plus missing, invented, historical and invalid-input citation controls |

The four new manual cases cover cloth separation, lost-item return, delayed
access and an Indonesian lost-item question. The four negative cases exercise
answer/source guards after deliberately invalid scripted responses or tool
arguments. They do not test a live model's willingness to refuse a request.

New cases require expected answer phrases and, for successful manual answers,
one fictional source containing the required fact. The runner verifies that
source IDs, names, text and fictional flags match actual evidence returned in
the current request. Web replies must keep source metadata separate; refusals
must disclose no source excerpts. It also checks unchanged picks/protected
rows, no pending proposal, and exactly one usage row per new case. The original
28 messages retain all frozen business-state assertions.

Fixtures use synthetic accounts and properties in real PostgreSQL. A restricted
backend role executes assistant tools. The six fictional SOPs are ingested once
as 31 chunks; actual local CPU embedding, pgvector search and relevance checks
run against them. Business fixtures reset between scenarios while preserving
the shared SOP corpus. The database is closed and the container stopped on exit.

## What the result establishes

The loopback Anthropic-compatible server scripts model tool choices and final
answer text. For new SOP cases it selects a required fact from actual returned
evidence and uses its real citation ID; negative controls remove or corrupt the
citation. The default frozen replay still echoes actual business tool results.
Both modes execute the real SDK, assistant loops, authorization, tools,
retrieval, citation finalization and usage persistence.

This establishes protocol, retrieval, answer/source and business-state
contracts. It does not measure live answer accuracy, model refusal capability,
model inference latency or token efficiency. Reported median/p95 timings are
local execution timings with cache/order effects; token totals are `null`.
Legacy runs before LangGraph, so timing differences are not a controlled
performance comparison. The Stage 1 live result remains 9 pass, 1 partial,
2 fail; this evaluation does not replace it.

The runner clears inherited provider/database settings, disables tracing and
uses only its own disposable fixture and loopback model server. It restores the
environment afterward. There is no live mode or fallback to a paid provider.

## Reports and CI

Each run reserves a new output path before starting. Default reports use UUIDs
under ignored `data/evals/stage3/`. Reports record completion, category failures,
source commit and dirty status, dataset digest, and SHA-256 hashes for runtime,
evaluation, corpus, migration, package and workflow inputs. A setup failure
leaves an incomplete report; a contract failure exits nonzero. Existing output
paths are rejected before fixture creation. Preserve prior reports when retrying.

Dataset v1 digest (including the frozen cases and explicit category mapping):

```text
04ab37dfb315fe0de861094b41fe1008888c266da44c53699ad3de5a9c9b0824
```

The [preview checks workflow](../../.github/workflows/preview-checks.yml)
runs unit/compiled-runtime and PostgreSQL/HTTP checks once per selector, then
`pnpm eval:stage3` once for its built-in two-mode comparison. It uses no
Production credentials or paid provider calls. Category summaries appear in
the job log; available JSON reports are preserved in the
`stage3-scripted-evaluation` artifact for seven days. Only
`data/evals/stage3/*.json` is uploaded, excluding env/Cloud/database files.
On 30 November 2026 (Australia/Sydney), [GitHub CI run 13](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/46311084391)
passed for commit `248c17d`. Its downloaded report passes 36/36 messages per
selector and 36/36 exact reply pairs, with zero paid API calls. All 71 recorded
input hashes match the committed files. See the
[CI evidence](../../docs/checkpoints/stage3-ci-hosted-preflight-2026-11-30.md).

The published `stage3-evaluation-langfuse` branch triggers these checks on
push. Vercel Git deployment is disabled for that branch.
See the [publication plan](../../docs/checkpoints/stage3-final-review-2026-11-30.md),
including the separate legacy Fly constraint before any main push or merge.

See the [28 November checkpoint](../../docs/checkpoints/stage3-evaluation-2026-11-28.md)
for the measured results and remaining hosted Langfuse work.

For the subsequently selected Cloud Hobby/Tokyo destination, see the separate
[local trace smoke guide](../../docs/guides/local-langfuse.md). This evaluation command
continues to disable telemetry; the smoke command explicitly exports synthetic
observations after project keys are configured.
