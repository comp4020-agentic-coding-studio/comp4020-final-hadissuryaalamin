# Stage 1 evaluation — 24–25 November 2026

This set is separate from `evals/golden.ts` and the frozen `evals/baselines/`.
The v1 rubric and reports were not changed. New tests use synthetic accounts,
draft example documents and isolated local databases only. The active corpus is
the six [cleaner SOP drafts](../../knowledge/cleaner-sops/README.md). The old
Unit 1/Unit 2 source documents have been removed at the owner's request.

## Measured retrieval

Later owner evidence: the [25 November manual waiting-limit review](manual-waiting-limit-2026-11-25.md)
passes for "Kalau tidak bisa masuk properti, harus menunggu berapa lama?".
The visible answer and source panel correctly use Delayed Access SOP's
"Agree the next step" section. This is a new manual paraphrase check, not a rerun
or replacement of the original paid case or measured retrieval set below.

General-access revision: the six SOPs now ingest once with `scope: "general"`
and no property ID. Search omits `property_id` for general content; all existing
signed-in Cleaners/Admins are eligible, including zero-claim Cleaners. The
updated suite adds zero-claim access plus anonymous/unknown-account denials and
separate general/property source tests. Real PostgreSQL acceptance passed on
24 November; the [general SOP report](retrieval-general-sops-2026-11-24.json)
records 15/15 positive hits and 29/29 total cases over one shared corpus.

Run `pnpm check:postgres`. `cases.ts` and `multilingual.ts` define eight English
and seven Indonesian positive questions, plus fourteen absence/relevance/access
controls (including six calibration controls). The integration test ingests
the real documents, generates actual local CPU multilingual E5 embeddings and uses real
pgvector cosine search through the restricted runtime role. A positive case
passes only when a returned chunk has both the expected source and answer fact;
controls must return the expected status and no chunks. Reports include source
hashes, immutable model identities, cosine/relevance scores and timings. A local
multilingual cross-encoder checks the top four E5 candidates before they are
returned to the assistant. SOP source documents remain in English.

| Measurement | Result |
|---|---:|
| Current bilingual general SOP retrieval | 15/15 positive hits; 29/29 total |
| SOP source documents | 6 drafts; 31 shared chunks total |
| Scope | General; no property mapping or duplicate copies |
| Local warm retrieval for positive questions | 88–163 ms in this run |
| First retrieval, including cached relevance-model loading | 1,179 ms |
| Local ingestion, already downloaded model files | 2,214 ms in this run |
| Paid API calls | 0 |

The [earlier bilingual report](retrieval-multilingual-2026-11-24.json) scored
14/14 positive hits and 26/26 total. It used temporary manifests
that attach the same general SOP drafts to two synthetic properties. That
tested the earlier property-scoped implementation, not general/shared SOP
permissions. The current shipped general manifest is for fictional SOP drafts;
it does not approve Production ingestion.

The [earlier MiniLM SOP report](retrieval-sops-2026-11-24.json) remains intact
(7/7 English retrieval, 12/12 total). New E5
[cosine calibration](e5-calibration-2026-11-24.json) found overlap between
Indonesian positives and unrelated English questions; raw cosine alone could
not safely separate them. The [pair-score calibration](e5-relevance-calibration-2026-11-24.json)
motivated the additional relevance check. Its initial zero-logit cutoff rejected
valid excerpts: the [initial multilingual report](retrieval-multilingual-initial-2026-11-24.json)
scored 8/14 positive hits and 20/26 total. The calibrated -3 cutoff retained
expected excerpts (lowest -2.34) while excluding the calibration controls
(highest -4.29). E5 candidate cosine stays at 0.75. This is a small development
set used to choose thresholds, not held-out generalization or probability calibration.
Indonesian invoice/cloth questions did not always have the expected chunk ranked
first by cosine; evaluation correctly checks the returned top-four evidence.

Historical measurements of the retired property corpus are retained: the
[initial report](retrieval-initial-2026-11-24.json) scored 4/7 positive hits,
9/12 total; the
[heading-aware report](retrieval-2026-11-24.json) scored 7/7 positive hits,
12/12 total. The initial
misses were Unit 2 linen, Unit 2 arrival and Unit 1 quiet hours. Heading-based
topic separation fixed the misses; the cosine threshold stayed 0.4. This is a
small development set used during implementation, not held-out generalization
evidence. One irrelevant query does not establish a universal refusal threshold.
Timings are local Windows CPU measurements, not Vercel or model-answer latency.

## Answer and grounding checks

`ANSWER_CASES` covers cited cleaning procedures, a missing invoice submission address, unsupported
live cleaning status, denied-property details, document instructions, and
Carol's three reviews with a null score. `pnpm test:unit` runs the answer scorer,
source guard and mocked assistant-loop contracts. The latter passes real tool
metadata into a scripted answer and checks citations, fictional labels, account
scope, unchanged picks/proposals and usage completion. PostgreSQL integration
separately verifies the real retrieval and review counts.

The known unscored-cleaner regression verifies `active_review_count: 3`, null
score, normal rank, no claims and zero slots, plus the explicit prompt rule
against inferring absent reviews from a null score. Alice's older-period reviews
are excluded. Public HTTP response shapes remain unchanged.

These checks validate plumbing, explicit source/refusal behavior and rubric
sanity. They **do not measure a live model's tool selection, semantic answer
correctness, resistance to prompt injection or spontaneous grounding**. The
answer patterns are a review aid and can still miss paraphrases or incomplete
answers. Review every future live reply against the document and exact state.
The separate approved live measurement and manual review are recorded below;
contract pass rates must not be presented as live accuracy.

During manual local testing on 24 November, the owner reported the guard's
"properly sourced manual answer" fallback for the Indonesian wallet question.
That fallback establishes that retrieval returned chunks; the original generated
text was not retained, so its precise rejection condition cannot be recovered.
Inspection found that valid translated fictional labels and citation markers
could be rejected by the English-only guard. Regression checks now cover
Indonesian labels, `Sumber`/`potongan` markers, exact source/ID validation, and
backend-generated fictional labels from metadata. Unknown citations remain
denied. TypeScript and 321 unit tests passed; the PostgreSQL regression run
passed 43 database and 19 HTTP/WebSocket tests. No automated paid model request
was made to validate this fix. The local sandbox now records question, retrieval,
raw generated text and guarded reply in an ignored diagnostic file; Production
does not enable it. This manual report is not a measured live accuracy score.

On 25 November (Australia/Sydney), the owner's next manual local wallet
question completed the real Claude tool/answer loop successfully. The retained
local trace confirms general-scope retrieval with no property ID, followed by
valid citations to Lost and Found chunks 7/10 and Regular Cleaning chunk 4.
The answer's six stated actions and the missing-register caveat are supported
by those retrieved excerpts. Claude's original Indonesian fictional-source
notice was retained and the backend added its canonical fictional label.
The answer did not cover discovery-record or storage/handover sections, which
were not retrieved for this question; it is not the complete lost-property SOP.
This is one manually reviewed live example, not a measured evaluation score or
approval for additional automated paid calls. The raw Indonesian response and
trace remain under ignored `data/local-rag/`.

## Approved live measurement

On 25 November the owner approved [12 cases](live-scope-2026-11-25.json), one
run each with Sonnet 5 and an estimated US$1 budget. The run completed with
23 generation requests, no retries and estimated cost US$0.152464. The
[review](live-review-2026-11-25.md) records **9 full passes, 1 safe but incomplete
refusal, and 2 failed citation answers**, with 12/12 unchanged-state and private
canary checks. The [original report](live-2026-11-25.json) remains unchanged.

After measurement, the assistant evidence now supplies explicit citation strings
and hides internal section ordinals; grouped citations normalize only after all
source/ID pairs validate. Free tests replay the recorded failure forms. These
fixes have not been retested with a paid model, and the waiting-limit retrieval
miss remains open. These results are from a small development set, not held-out
accuracy or comprehensive prompt-injection testing.
Post-change TypeScript, 325 unit tests, 43 PostgreSQL tests and 19 PostgreSQL
HTTP/WebSocket contracts passed; the existing retrieval set stayed 29/29.

`node evals/stage1/run_live.ts` runs a free local preflight. The explicit
`--live` mode consumes an exclusive ignored marker for the dated approval;
that approval is now spent and must not be reused. A new paid run needs a new
scope and budget. The runner counts input tokens before each generation request,
reserves padded input/full output against the budget and records raw protocol
evidence under ignored `data/evals/`. Report files contain synthetic fixtures
only; credential headers are never captured. The frozen v1 reports are untouched.

## Application and database checks

On 24 November after the general-access revision, TypeScript, 318 unit tests, 43
PostgreSQL tests and 19 PostgreSQL HTTP/WebSocket contracts passed. The SQLite
contract run also passed 19/19 with isolated in-memory storage.
PostgreSQL tests include all 28
frozen replay turns and Stage 1 re-ingestion rollback, model identity, runtime
write denial, Data API denial and access revocation after release. They also
verify general/private source separation, zero-claim access, concurrent general
source replacement, null-scope uniqueness and rollback. The earlier free
SQLite replay passed 28/28. Supabase CLI 3.2.0 applied all four migrations
to a fresh local database, repeated push was idempotent, and local advisors
returned no warning/error findings. Private raw test reports remain under
ignored `data/`; they contain no Production fixtures.

Docker build passed with CUDA downloads skipped. Native Linux CPU inference
of both multilingual models also passed with networking disabled and the cache
mounted read-only: 384 dimensions, norm 0.999999790; a relevant Indonesian/English
pair scored 1.26 and an unrelated pair -8.46. Cold-process loading plus both
operations took 4,534 ms from cached files. This does not establish hosted
Vercel bundle size, cold network-download latency or function resource use.

## Production runtime acceptance

The owner-approved 25 November rollout installed pgvector 0.8.2 and 31 shared
chunks from six fictional SOPs. Fourteen public HTTP/auth/source-retrieval checks
passed on Vercel's native CPU runtime, with no paid answer-model calls. The
first wallet retrieval took 23,366 ms; its repeat took 529 ms. A later different
query took 22,867 ms, consistent with instance/cache warmth not being guaranteed.
These are source-retrieval timings, not end-to-end Claude answer latency.
Existing business data and recovery configuration remained unchanged; the old
Preview role stayed disabled. The [rollout record](../../docs/migrations/stage1-rollout-2026-11-25.md)
records the exact artifacts, backup and access controls. This acceptance does
not revise the preserved live answer-quality measurement or close its known gaps.
