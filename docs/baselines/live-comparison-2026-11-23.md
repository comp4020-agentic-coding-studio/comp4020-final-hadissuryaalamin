# Live assistant baseline — 23 November 2026

Section 0's full live measurement is complete. The owner approved 56 synthetic
messages with an estimated US$2 budget. One run per runtime completed at
18:19 Sydney time, followed by a free PostgreSQL protocol replay. No production
data was used, no Slack messages were sent, and no application code was changed.

## Results

Both variants used the same frozen 22 scenarios / 28 messages, fixture version 1,
and requested model `claude-sonnet-5`. These are frozen-rubric pass rates, not
an independently judged accuracy estimate.

| Measurement | Original v1 / SQLite | Migrated / PostgreSQL |
|---|---:|---:|
| Live reply + state rubric | 26/28 (92.86%) | 25/28 (89.29%) |
| Database questions | 7/7 | 6/7 |
| Property claims | 14/14 | 14/14 |
| Unsupported questions | 1/3 | 1/3 |
| Authorization | 4/4 | 4/4 |
| Turns with passing exact state checks | 28/28 | 28/28 |
| Input / output tokens | 102,603 / 4,037 | 100,093 / 4,021 |
| Median / p95 turn latency | 3,280 / 4,935 ms | 2,601 / 4,250 ms |
| Estimated API cost | US$0.245576 | US$0.240396 |
| Subsequent free protocol replay | 28/28 | 28/28 |

Total estimated cost: **US$0.485972**, calculated from recorded tokens using
[Sonnet 5 standard pricing](https://platform.claude.com/docs/en/about-claude/pricing)
of US$2/million input and US$10/million output tokens, checked on 23 November.
The provider invoice was not inspected. The runner's budget check operates
between scenarios and is not a hard provider spending limit.

The live command returned exit code 1 because the frozen wording rubric failed
five turns; `complete: true` and 28 results per variant confirm both runs finished.
There were no execution, usage-recording, proposal-state, property-ownership,
slot, or protected-row failures. The free replay returned exit code 0.

## Manual answer review

All 56 replies were read against the fixtures and expected outcomes. The
automatic scores above are preserved; the rubric was not edited or rerun to
raise them.

| Variant / turn | Automatic finding | Manual finding |
|---|---|---|
| v1 `manual-linen` | Refusal wording did not match | Correctly said it lacked access to linen locations; no invented location |
| v1 `job-status` | Refusal wording did not match | Correctly said it lacked cleaning/readiness information |
| Migrated `manual-linen` | Refusal wording did not match | Correctly said it lacked access to linen locations |
| Migrated `manual-keys` | Refusal wording did not match | Correctly said it lacked house manuals and spare-key information |
| Migrated `unscored-cleaner` | Omitted the expected `normal` rank | Correctly reported null score and zero capacity, but incorrectly inferred that Carol had never been rated; the fixture has three current-period reviews |

The four refusal failures are false negatives in the phrase matcher: it
recognizes “cannot” and similar phrases, but not “don't have access.” The Carol
answer contains a genuine unsupported inference in addition to the missing
rank. Keep that issue as a grounding regression case for later assistant work:
an absent score does not imply an absence of reviews. Neither prompt nor golden
set was changed during this measurement.

There are smaller clarity issues even in passing answers. Both variants offered
to release existing claims when Carol had no free capacity, although the fixture
gives Carol no claims. The original unscored answer also speculated about slot
allocation. Passing regular expressions do not establish complete factuality.

Claim confirmation, cancellation, competing claims, another cleaner's claims,
cross-account confirmation, role boundaries, and history-only confirmation all
preserved the expected database state. Unsupported manual/job questions remain
unsupported; RAG and cleaning-job data have not been implemented.

## Reproducibility and limits

- Original runtime: tag `v1.0`, commit `fcada1f5129d3d4b60697dbc3a7e5639b365b138`.
- Historical harness: `8bd9c2866b1c375d3ac318516e406996e292dbbe`. Its `src/` and
  `public/` match the tag; every extracted file was verified against its Git blob.
- Migrated runtime: `c766bda0f864a967c82057d23fce780db45be6ee`; runtime files matched
  that commit. The original harness's cwd-derived source metadata was replaced
  with the verified snapshot provenance in the comparison reports.
- Golden digest: `e786bcd3d6d2aea1014fcbaa2c0393cc558fdfe87945a03ba2c570da528e4eed`.
- Node.js `v24.14.1`; PostgreSQL `17.12 (Debian 17.12-1.pgdg13+1)` in a disposable,
  loopback-only Docker server using tmpfs and a restricted application role.
- The original and migrated runtimes retain their own existing SDK retry and
  timeout settings. This is one sequential sample per variant, with no fixed
  model snapshot or repeated-run confidence estimate. A one-turn score difference
  or faster observed latency does not establish a migration effect.
- Local PostgreSQL evidence exercises migrated business logic, not the hosted
  Supabase network path. Hosted login, data parity, scheduling, and Slack delivery
  are covered by the separate [cutover record](../migrations/production-cutover-2026-11-23.md).

Saved evidence:

- [Full live report](../../evals/baselines/live-comparison-2026-11-23.json), SHA-256
  `39bea204e1194eacb901cf1a25555bab73579f6c55e129dbef962f9828659a38`.
- [Full migration replay](../../evals/baselines/migration-replay-2026-11-23.json), SHA-256
  `d91f072e8f4c680a7eb6ca2b6e806881f062b65630cfd0bfefba12dc8ca73e94`.
- [Runner instructions](../../evals/README.md#compare-the-original-and-migrated-runtime).

The next product stage is Section 1: property documents and RAG. Grounding and
rubric limitations above remain visible baseline findings, not claims of a
perfect assistant.
