# StayCrew v2 — plan

**Primary objective:** make StayCrew an independently owned and operated personal project. Migrate the repository, hosting, database, AI credentials, Slack integration, secrets, deployment pipeline, and public URL out of the course setup. Complete and verify that migration before adding the v2 features below. See [the migration plan](migration.md) for the inventory, cutover sequence, and acceptance checks.

**Confirmed direction (22 November 2026):** move the frontend and Fastify backend to **Vercel**, migrate the existing course data from SQLite to **Supabase PostgreSQL**, and minimize recurring costs using suitable free plans. Keep the existing TypeScript app, plain frontend, Admin/Cleaner login, and business rules. Adapt state, Slack background work, and real-time updates for serverless execution. AWS/Lightsail is deferred. See [migration.md](migration.md) for costs, implementation stages, and acceptance checks.

**Current status (25 November 2026):** the independent Vercel/Supabase deployment is operational with imported course data, owner-managed credentials, Admin/Cleaner login, Slack integration and recovery. The old Fly machine remains stopped. **Section 0 is complete**, including the [live comparison](../baselines/live-comparison-2026-11-23.md). **Section 1 is live in Production**, with pgvector, 31 shared chunks from six fictional SOPs, source-aware assistant integration and native CPU retrieval on Vercel. Fourteen public HTTP/auth/retrieval checks passed with existing business data and recovery configuration unchanged. The initial 12-case live Claude review remains 9 passes, 1 safe incomplete refusal and 2 citation failures; citation fixes have free regression coverage, while their paid recheck and the waiting-limit retrieval miss remain open quality items. See [property documents](../guides/property-documents.md) and [Stage 1 evidence](../../evals/stage1/README.md). The later local Stage 2 implementation is recorded below.

**Stage 2 update (26 November 2026):** LangGraph orchestration is complete and active in Production with `ASSISTANT_ORCHESTRATION=langgraph`. The checked-in default remains the Stage 1 loop. See the [Production release](../migrations/stage2-production-2026-11-26.md) for source, activation and rollback evidence. Both modes pass the frozen scripted comparison on SQLite and PostgreSQL; live model accuracy, tokens and cost were not remeasured. See the [Stage 2 comparison](../../evals/stage2/README.md). Sections 3 onward remain future product work.

Take StayCrew from a live course assignment to a small production system: it answers questions from real documents (RAG), runs on an agent framework, is measured and traced, deploys itself through CI/CD, and covers more of the short-stay operation than cleaning.

Subsequent owner evidence: a [manual waiting-limit paraphrase](../../evals/stage1/manual-waiting-limit-2026-11-25.md)
now returns the correct Delayed Access source and explains Admin-confirmed limits
without inventing minutes. The earlier miss is not present in this observed reply.
The exact original paid case and other paraphrases have not been re-evaluated;
the original 9 pass / 1 partial / 2 fail report remains unchanged.

**Original v1 starting point:** Node.js 24 + TypeScript + Fastify, SQLite through `better-sqlite3`, plain HTML/CSS/JavaScript, and WebSocket updates. The web assistant and signed Slack webhook called a shared Anthropic SDK tool loop. Existing tools read cleaner status, rankings, reviews, and property claims; writes used a proposal/confirmation flow. There was no bookings table, cleaning-job status model, PostgreSQL connection, or RAG implementation. Docker and GitHub Actions already existed, with deployment configured for the course Fly.io app. PostgreSQL and independent hosting are operational; scoped RAG is implemented locally. Bookings and cleaning-job status remain future work. The fact-bank references (F141, F142, F186, F187, F191, F200) are historical context and must not override the code's actual capabilities. The next product goal remains covering more of the short-stay operation (F189).

**Gaps it closes:** RAG and vector databases (F156, F211), LLM frameworks / agent SDKs (F161, F213), MLOps / production deployment, deploying to a cloud service (F162).
**Time:** the original v2 estimate was about 3 weeks of evenings (weeks 2–4 of the learning plan). Scope the Vercel/Supabase migration, database conversion, and serverless adaptations separately from the later v2 features.

> Implementation baseline: keep the existing TypeScript application and Vitest checks. Use TypeScript for the agent and eval runner; a local Python embedding worker is an optional, separately documented choice. Record any database or other stack change in `docs/decisions/` before implementing it.

---

## 0. Baseline first (evening 1)

Progress through 23 November 2026: the `v1.0` tag, existing application checks,
22 synthetic assistant scenarios (28 messages), a replay/live eval runner,
and WAL-aware SQLite backup tooling are in place. The private personal repository
now retains the existing history and tags. The [authoritative Fly backup](../backups/fly-v1-2026-11-22.md)
has been captured, downloaded with explicit destination approval, verified,
and restored into an isolated copy. The [baseline record](../baselines/v1.md)
distinguishes the initial protocol replay from the later live model evaluation.
The [PostgreSQL implementation](../migrations/postgresql-2026-11-22.md) now includes
the schema, importer, async runtime, production-data rehearsal, and real
concurrency checks. [Durable proposals, Slack jobs, and browser polling](../guides/serverless-state.md)
are implemented and verified locally. Hosted lifecycle, scheduling, Preview acceptance,
and Production cutover are complete; see the cutover record above.

The full **live** comparison is complete: original v1 SQLite scored **26/28**
and migrated PostgreSQL **25/28**, using the same synthetic messages and model.
All exact state checks passed. The [reviewed report](../baselines/live-comparison-2026-11-23.md)
records four refusal-wording false negatives and an unsupported inference about
an unscored cleaner. The frozen rubric and application code were not changed to
raise the scores. Combined estimated API cost was **US$0.485972**, within the
owner-approved estimated US$2 budget. A subsequent free PostgreSQL protocol
replay passed **28/28 per variant**. Section 0 records a measured baseline, not
a claim of perfect answer quality; the next product stage is Section 1.

- Tag the current version `v1.0` in git so you can always compare.
- Write a small **golden set** of 20–30 Slack messages with the expected outcome:
  - status, ranking, and property-ownership questions → expected database answer
  - property claim/release requests → expected proposal, confirmation, and result under the caller's account
  - job questions ("is Unit 4 cleaned?") → v1 cannot answer these yet; record the expected unsupported response
  - manual questions ("where is the spare linen at Unit 4?") → v1 cannot answer these yet; note that
- A script `evals/run_evals.ts` that sends each message through the agent (no Slack needed) and scores it. Run it on v1 and save the numbers. Every later step is compared to this.
- Complete the independent-hosting migration in [migration.md](migration.md), keeping the existing auth, ranking, claim-race, assistant, and Slack behavior working. Rerun the baseline against the new environment before adding v2 features.

## 1. Documents and RAG with pgvector (week 1)

**Implementation evidence, 24 November 2026:** [ADR 0006](../decisions/0006-property-document-retrieval.md)
records the choice before implementation. The initial four fictional property
documents were replaced at the owner's request by six English cleaner SOP
drafts: regular cleaning, lost and found, damage, delayed access, preferred
properties and invoicing. The current corpus has 31 general SOP chunks,
stored once without a property mapping, using pinned CPU multilingual E5 embeddings, following the
owner-approved switch in [ADR 0007](../decisions/0007-multilingual-embeddings.md).
The owner approved general SOP access for every signed-in Cleaner/Admin in
[ADR 0009](../decisions/0009-general-cleaner-sop-access.md), including Cleaners
without claims. Ingestion now requires an explicit general/property scope.
The shipped SOP manifest is general; property-specific documents retain their
claim-based restrictions. Heading-aware chunks
respect a conservative 224-token maximum, including E5's passage prefix.
The shared retrieval backend filters by the current account's requested general/property scope
and model before exact cosine ranking (top four, minimum similarity 0.75), then
checks candidates with a local multilingual cross-encoder (raw logit >= -3;
[ADR 0008](../decisions/0008-multilingual-relevance-check.md)). General queries
need no property ID. Admin can read all property-specific documents; Cleaner
only current claims. Answers require retrieved
citations and fictional labels; unavailable evidence yields an explicit unknown.
The unscored-cleaner fix supplies active-period review counts and prompt rules.

TypeScript, 314 unit tests, 41 PostgreSQL tests and 19 PostgreSQL HTTP/WebSocket
contracts passed after the multilingual switch, as did Docker build and offline
native Linux CPU inference for both models. The earlier SQLite HTTP run passed
19/19. New bilingual retrieval cases scored 14/14 positive hits and 26/26 including controls;
the original property-corpus reports are preserved as history. Both runtimes' free frozen replay passed
28/28. Local migration/advisor checks passed. These are retrieval and scripted
answer contracts, not live answer accuracy. The frozen baseline was not edited.
For the subsequent general-access change, TypeScript, 318 unit tests, 43 real
PostgreSQL tests and 19 contracts per SQLite/PostgreSQL HTTP/WebSocket run
passed. General SOP retrieval scored 15/15 positive hits and 29/29 including
controls, using one shared corpus of 31 chunks. Supabase CLI applied all four
migrations to a fresh local database; repeated push was idempotent and local
advisors returned no findings. The new report is separate from earlier reports.
The [interactive local sandbox](../guides/local-rag.md) provisions a disposable Docker
database, ingests the general SOPs and starts the existing UI with real Claude
configuration. Startup retrieval and HTTP login checks use no paid API calls;
manual chat sends use the owner's configured provider account.
An owner-reported manual wallet-answer rejection led to a language-independent
fictional label and validated Indonesian citation normalization. TypeScript and
321 unit tests passed, with 43 PostgreSQL and 19 HTTP/WebSocket regression tests
also green. The original raw model reply was not retained; local-only diagnostics
are now enabled for the next manual check. No paid automated retest was run.
On 25 November, the owner's next manual wallet question passed qualitative
source review against its retained real-Claude trace: all stated facts and
three citations matched retrieved general SOP chunks. This single live example
does not measure overall answer quality; discovery-record and storage sections
were outside its retrieved evidence. No additional automated paid call was made.
The subsequent [approved 12-case live run](../../evals/stage1/live-review-2026-11-25.md)
completed for estimated US$0.152464, using 23 generation requests and no retries.
Manual review found 9 full passes, 1 safe incomplete refusal and 2 citation
failures. All 12 protected-state and private-canary checks passed. The frozen
baseline and original measured Stage 1 report remain intact. After measurement,
the assistant evidence now hides section ordinals and supplies exact citation
strings; the guard validates/expands grouped IDs. The waiting-limit retrieval
miss remains open, and these citation changes have no new paid measurement.
Post-change TypeScript, 325 unit tests, 43 PostgreSQL tests and 19 PostgreSQL
HTTP/WebSocket contracts passed; the existing retrieval set stayed 29/29.
The owner then requested a hosted rollout. Read-only hosted inspection and a
61-file deployment-source review are complete. The owner clarified that the
existing Production web/database are the intended destination. A fresh
Production backup/restore passed, as did 331 unit tests, 43 PostgreSQL tests,
19 HTTP/WebSocket contracts and a CPU-only Vercel build-only Preview. After
concrete owner approval, the two migrations and 31 general SOP chunks were
applied to Production. Fourteen public login/auth/retrieval checks passed,
including native CPU E5/relevance inference: a cold query took 23,366 ms and
its repeat 529 ms. Another request took 22,867 ms, so cache warmth is not
guaranteed across instances. Existing business rows, cron configuration and
the disabled Preview role were preserved. No paid inference or Slack message
was initiated during rollout. See the [rollout record](../migrations/stage1-rollout-2026-11-25.md).
See [Stage 1 evaluation](../../evals/stage1/README.md) and the
[ingestion/rollout runbook](../guides/property-documents.md). The six Production sources
retain fictional labels and require owner approval before becoming real operating
policies. Outstanding answer/retrieval issues remain documented. Any
further paid measurement needs a new approved scope and budget.

Post-release follow-up: the owner reported an unnecessary property clarification
for a general wallet procedure. Read-only inspection confirmed King01 exists but
has no private manual. A [routing/history regression](../../evals/stage1/property-context-2026-11-25.md)
now clarifies general-procedure intent and rejects historical citations without
current-turn retrieval. At the owner's request, the assistant search tool is
general-only (`query` without property filters), and property-specific search
instructions have been removed. Backend/source-API property authorization stays
restricted. The owner explicitly requested deployment; release
`dpl_FJPt6ssU5nMTJihwpDfu43HrU6cK` is READY and serves the Production domain.
All 61 deployed source hashes match the reviewed package. TypeScript, 336 unit,
43 PostgreSQL and 19 HTTP/WebSocket tests passed. No database changes or paid
model calls were made; live answer behavior has not been re-evaluated.

The owner's next refinement adds exact original chunk text alongside each
validated manual reference, once per cited chunk, and asks the model to omit
closing commentary about property scope. No schema or re-ingestion is needed.
TypeScript, 337 unit tests, 43 PostgreSQL tests and 19 HTTP/WebSocket contracts
passed. Follow-up release `dpl_2JZqJU2egGK7nsu7qqjFmVH28TDk` is READY and serves
the Production domain; all 61 deployed source hashes match the reviewed package.
No new paid model call was made. The scope-commentary instruction has not had
a live Claude answer-quality retest.

The owner found inline raw excerpts too noisy. Web answers now return validated
source metadata separately and show the excerpts in a closed `View sources`
disclosure, excluding them from conversation history. Plain-text callers keep
compact citations. Dedicated-SOP/minimal-citation guidance replaces indiscriminate
source listing; live citation selection still needs qualitative measurement.
TypeScript, 339 unit tests (including actual-page DOM/source disclosure and XSS
checks), 43 PostgreSQL tests and 19 HTTP/WebSocket contracts passed.
Release `dpl_7vV7F2WfFVxeJdU9ETWiaWLfZMRu` is READY and serves the Production
domain; all 61 deployed source hashes match. No schema/ingestion changes or paid
model calls were made. No full-browser visual or new live Claude test was run.

After accepting the source disclosure, the owner requested removal of the
`Fictional example (draft SOP)` heading. Web answers no longer add it; known
English heading variants are removed after source validation. Draft status stays
in the source panel and document metadata. Plain-text callers retain the label.
TypeScript, 340 unit tests, 43 PostgreSQL tests and 19 HTTP/WebSocket contracts
passed. Release `dpl_EUfc4Ugsz333PbuwrTmoe7vY9Tgo` is READY and serves the
Production domain; all 61 deployed source hashes match the reviewed package.
No database, ingestion, protection changes or paid model calls were made.

The owner then simplified visible source headings to the manual title alone.
Chunk IDs and fictional status remain in metadata. TypeScript and 18 focused
source/UI/assistant tests passed. Release `dpl_GtkJ2FrEJTapYPLe82mChSMSNPay` is
READY and serves Production; all 61 deployed source hashes match the reviewed
package. No database/ingestion changes or paid calls were made.

- **Content (owner revision):** general cleaner SOPs for regular cleaning, lost and found, damage reporting, delayed access, preferred-property selection and invoice preparation. Business-specific policies remain owner-review items; do not invent locations, contacts, prices or deadlines. The old Unit 1/Unit 2 source documents have been removed.
- **Store:** after the hosting migration has moved the app to Supabase PostgreSQL and verified the existing data and claim-race behavior, enable `pgvector`. Table `doc_chunks(id, property_id, source, chunk_text, embedding vector)`.
- **Ingestion script:** load files → split by heading into at most 224 model tokens with overlap for long sections → embed → insert. Keep source and explicit scope on every chunk; general chunks have a null property ID.
- **Embeddings:** use the owner-selected multilingual E5 sentence transformer on CPU with distinct query/passage prefixes. Rebuild all chunks when changing model or protocol; the initial MiniLM reports remain historical evidence.
- **Retrieval:** filter by permitted general/property scope and model first, then vector similarity and relevance, returning up to four chunks **and their sources**.
- **Answer rule:** the bot quotes the source ("From: Unit 4 house manual") and says "I don't know" when nothing relevant is found.
- **Measure:** keep document questions separate from the frozen v1 golden set; report retrieval hit rate (did the right chunk come back?) and answer correctness.

## 2. Agent on LangGraph (week 2, first half)

**Completed locally, 26 November 2026:** web and Slack now select the legacy
loop or the three-node graph through the shared assistant entry point. Prompt,
role-scoped tools, proposal/version checks, citations, error handling and usage
accounting are shared. Failed requests never automatically replay writes through
the other implementation. TypeScript and **390 unit tests per selector** pass.
Each mode also passes 19 SQLite HTTP/WebSocket contracts, 43 PostgreSQL tests,
19 PostgreSQL HTTP/WebSocket contracts and 29 retrieval checks (15 positive).
The unchanged golden set passes 28/28 scripted messages in each mode on each
database, with exact reply agreement. The [comparison and limits](../../evals/stage2/README.md)
include local latency measurements; live model accuracy/tokens remain unmeasured.
Production subsequently enabled LangGraph in the [recorded release](../migrations/stage2-production-2026-11-26.md); no paid evaluation was performed.
The checkpoints below record the implementation sequence, not pending work.

**Dependency checkpoint, 25 November 2026:** [ADR 0010](../decisions/0010-langgraph-orchestration.md)
records pinned LangGraph/Core/Zod dependencies and the request-scoped graph
design. TypeScript, 342 unit tests, 19 isolated SQLite HTTP/WebSocket contracts,
native Node ESM graph invocation and an offline frozen install pass. The
application still uses the Stage 1 loop; graph integration, feature-flag
selection and old/new behavior comparison remain unimplemented.

**State/model-node checkpoint, 25 November 2026:** `src/assistant/graph.ts` now
defines request-scoped state and a `call_model` node using the existing
Anthropic SDK protocol. Six scripted node tests, TypeScript, 346 unit tests,
19 isolated SQLite HTTP/WebSocket contracts and native Node/SDK loopback replay
pass. The node captures tool requests without executing them. The application
still uses Stage 1; tool/finalization nodes, bounded routing, usage/error
integration, the feature flag and full behavior comparison remain pending.

**Tool-node checkpoint, 25 November 2026:** `createRunToolsNode` now delegates to
the existing role-scoped dispatcher with a captured backend context/proposal
version. It appends ordered tool results and raw SOP evidence while retaining
Stage 1 citation formatting. Nine new synthetic tests, TypeScript, 355 unit
tests, 19 isolated SQLite HTTP/WebSocket contracts and a native SDK/model/tool
loopback replay pass. Finalization, bounded routing, usage/error integration,
feature-flag selection and full comparison remain pending; web/Slack still use
Stage 1. PostgreSQL/hosted behavior was not remeasured.

**Finalization-node checkpoint, 25 November 2026:** `createFinalizeNode` now
uses the unchanged Stage 1 citation/source guard and stores validated `reply`
separately from model text. Eleven new graph tests, TypeScript, 366 unit tests,
19 isolated SQLite HTTP/WebSocket contracts and native SDK/model/tool/finalize
replay pass. Bounded routing, round-limit fallback, usage/error/debug integration,
feature-flag selection and full comparison remain pending. Web/Slack still use
Stage 1; no PostgreSQL, hosted or paid answer-quality remeasurement was performed.

**Bounded-routing checkpoint, 26 November 2026:** `createAssistantGraph` now
connects the three nodes with conditional edges and preserves Stage 1's six-call
budget, sixth-response tool execution and exhaustion fallback. Limits are shared
with the legacy loop. Eleven new routing tests include four scripted termination
parity cases on fresh identical fixtures. TypeScript, 377 unit tests, 19 isolated
SQLite HTTP/WebSocket contracts and native conditional-graph SDK replay pass.
Web/Slack still use Stage 1. Usage/error/debug handling, feature-flag selection
and full old/new comparison remain pending; PostgreSQL/hosted checks and live
answer accuracy were not remeasured.

Before starting this stage, the owner requested the
[Stage 1 Git checkpoint](../checkpoints/stage1-rag-2026-11-25.md), identified by
annotated tag `stage1-rag-2026-11-25`. The checkpoint records the shipped RAG
implementation, evaluation limits and verification without changing Production.

- Rebuild the agent loop as a **LangGraph** graph:
  - tools: preserve the existing role-scoped read tools, `propose_*`, `execute_pending_action`, and `cancel_pending_action`; add `search_manuals` for RAG. Add job-status and turnover tools only after their data model exists in step 4.
  - nodes: understand request → pick tool(s) → check result → reply in Slack
- Keep **guardrails**: typed tool inputs with runtime validation in TypeScript, only allowed actions, ask for confirmation before changing property claims.
- Keep v1 (direct API calls) runnable behind a flag, and run the golden set on both. Write the comparison in the README: accuracy, latency, tokens.

## 3. Evaluation and tracing (week 2, second half)

**Local tracing checkpoints (27 November 2026):** an opt-in, allowlisted Langfuse
boundary now instruments assistant requests, direct SDK calls, tools, retrieval
and citation finalization in both orchestration modes. Web/Slack tests inject
in-memory providers; application startup still configures no provider, service
or network exporter. See [ADR 0011](../decisions/0011-langfuse-tracing.md), the
[foundation checkpoint](../checkpoints/stage3-telemetry-foundation-2026-11-27.md)
and [instrumentation evidence](../checkpoints/stage3-assistant-tracing-2026-11-27.md).

**Slack/lifecycle checkpoint (28 November 2026):** per-attempt job and delivery
spans, shared two-second flush waits, web background registration and owner-only
provider shutdown are verified locally. Default startup still creates no
provider or exporter. See [checkpoint evidence](../checkpoints/stage3-slack-lifecycle-2026-11-28.md).

**Category evaluation checkpoint (28 November 2026):** the separate versioned
`pnpm eval:stage3` runner passes database 7/7, claims 14/14, manual 4/4 and
refusal controls 11/11 per selector, with 36/36 exact reply pairs. It uses
scripted model choices/answers, real isolated PostgreSQL and CPU retrieval;
it does not establish live answer quality. The free CI step is configured
locally and has not run on GitHub. Frozen datasets/reports remain unchanged.
See the [dataset guide](../../evals/stage3/README.md) and
[checkpoint evidence](../checkpoints/stage3-evaluation-2026-11-28.md). Hosted
Langfuse ingestion, a UI trace and hosting/export approval remain open.

**Cloud exporter checkpoint (28 November 2026):** the owner selected Cloud
Hobby in Tokyo. An opt-in isolated OTLP provider, application startup wiring
and synthetic `pnpm trace:stage3` command are ready and tested against loopback.
459 unit tests and 19 HTTP/WebSocket contracts pass per selector; the 36-message
category evaluation remains green in both modes. Project keys, actual Cloud
ingestion and UI screenshot are pending. See [local setup](../guides/local-langfuse.md)
and [checkpoint evidence](../checkpoints/stage3-cloud-exporter-2026-11-28.md).

**Cloud ingestion checkpoint (28 November 2026):** after the owner corrected
the private Tokyo project keys, transport acceptance and Observations API v2
read-back passed for both synthetic claim traces: 11 observations per mode,
22 total, with correct nesting and empty input/output fields. No paid model
or Production change was involved. Browser UI review/screenshot and an actual
GitHub CI run remain pending; see
[ingestion evidence](../checkpoints/stage3-cloud-ingestion-2026-11-28.md).

**Screenshot review (28 November 2026):** the owner supplied the selected
LangGraph trace's Tree view. Its 11-observation nesting was visually verified;
the original PNG is embedded in the README and linked from the ingestion
receipt. The single-trace screenshot requirement is satisfied. Legacy remains
API-verified without a separate UI review. Actual GitHub CI execution and
hosted runtime lifecycle acceptance remain open.

**Readable outcomes checkpoint (30 November 2026):** claim results and delivery
outcomes now appear as fixed Tree labels and generated Preview outputs.
The real local worker demo verifies a committed claim, simulated failed send
and saved-reply retry without another claim/model invocation. Both new
17-observation Cloud traces passed API read-back. TypeScript, 469 unit tests
and 19 HTTP contracts per selector passed; PostgreSQL commit/rollback checks
and the 36-message category evaluation per selector also passed. New UI review,
actual GitHub CI execution and hosted runtime lifecycle remain open. See the
[checkpoint](../checkpoints/stage3-readable-outcomes-2026-11-30.md).

**Temporary synthetic IO checkpoint (30 November 2026):** at the owner's
request, `pnpm trace:stage3 --show-demo-io` adds complete logical input/output
for learning, gated by an explicit capability and synthetic root. Both Cloud
traces have 17/17 IO pairs, verified by API. Credentials remain redacted;
ordinary startup and the command without the flag retain the previous capture
policy. TypeScript, 477 unit tests and 19 HTTP tests per selector passed, with
the 36-message category evaluation still green per selector. New UI review is
pending. See [checkpoint evidence](../checkpoints/stage3-synthetic-io-2026-11-30.md).

**Final local review / CI preparation (30 November 2026):** the check workflow
explicitly tests both selectors, pins official actions and preserves only
scripted category reports. The planned review branch
`stage3-evaluation-langfuse` has a CI push trigger and a branch-specific Vercel
auto-deploy block; `main` retains its Vercel Git deployment block. Pinned
Node 24.21.0 / pnpm 11.9.0 rehearsal passed 477 unit, 43 PostgreSQL and 19 HTTP
tests per selector, plus the category evaluation at 36/36 each. No push or
GitHub run occurred. The legacy main-only Fly deploy job must be handled before
main publication/merge. See the [review and publication plan](../checkpoints/stage3-final-review-2026-11-30.md).

**GitHub CI / hosted preflight (30 November 2026):** the owner published
`stage3-evaluation-langfuse` at `248c17d`. GitHub run 13 passed typechecking,
477 unit/compiled-runtime, 43 PostgreSQL and 19 HTTP tests per selector.
The downloaded category report passes 36/36 per selector and 36/36 exact reply
pairs with zero paid calls; all 71 recorded input hashes match the commit.
Read-only hosting inspection confirms Production still serves Stage 2.
The previous Preview database access remains retired and no dedicated active
Preview database is identified. Hosted acceptance needs an isolated target;
the old assistant stub bypasses tracing and cannot establish model-span
coverage. No hosted write, merge or deployment occurred. See
[CI evidence and the proposed hosted checks](../checkpoints/stage3-ci-hosted-preflight-2026-11-30.md).
This closes the CI requirement, not Stage 3 hosted rollout acceptance.

**Isolated Preview database preparation (30 November 2026):** the owner selected
the existing personal organization and accepted the US$0/month project quote.
`StayCrewV2 Stage3 Preview` is active in Sydney, separate from Production.
Its four application migrations match the repository, nine private tables have
RLS and the restricted runtime role is provisioned. Catalog and advisor checks
passed. Application pooler login, client TLS and rollback-only DML checks also
passed using the owner's Connect endpoint. After the owner enabled SSL
enforcement, a fresh strict check verified both TLS legs and repeated the
rollback/permission checks successfully. No fixture data or deployment is present.
See the [database checkpoint](../checkpoints/stage3-preview-database-2026-11-30.md).

**Preview fixture/model preparation (30 November 2026):** the isolated database
now contains four synthetic accounts, three cleaners, 18 reviews, four properties,
two initial picks and 31 fictional SOP chunks. A separate Preview package runs
the original application through a stateless loopback model and rejects
Production configuration. Typechecking, 493 unit tests and a compiled local
rehearsal with 12 HTTP checks/six usage rows per selector passed; rehearsal
claim/job/usage state was restored. No paid provider, real Slack send, Cloud
telemetry or Vercel deployment was used. Hosted trace identification/export,
runtime lifecycle, delivery-failure recovery and deployment approval remain
open. See the [checkpoint](../checkpoints/stage3-preview-fixture-driver-2026-11-30.md).

**Hosted Preview tracing (30 November 2026):** after explicit approval, the
owner's Vercel project received branch-only Preview configuration and a separate
synthetic source deployment. Its first build exposed a Fastify entrypoint
detection issue; a direct framework import in the generated loader fixed it.
The READY deployment passed proposal, confirmation, cited SOP and simulated
Slack worker checks. Independent Cloud API reads verified four traces and
23 observations. Test state was restored, temporary access was revoked and
Production still serves Stage 2. Typechecking, 493 unit tests per selector and
the updated compiled rehearsal passed. The small loader fix remains
uncommitted. Hosted failed-send/retry recovery and runtime termination checks
remain open. See the [checkpoint](../checkpoints/stage3-hosted-tracing-2026-11-30.md).

**Hosted delivery retry (30 November 2026):** the owner requested the next
synthetic Preview failure case. A sender confined to the generated package
fails the first send using the durable job attempt number and accepts its
saved reply on retry. An initial PostgreSQL lookup bug in that simulator was
fixed and covered by the compiled rehearsal. The corrected Vercel deployment
passes natural 30-second backoff, duplicate-event handling and signed recovery.
Cloud API read-back verifies three job traces/16 observations: the claim
commits before `delivery_failed`; retry has `reusedReply=true` and no new
generation. Usage and claim counts stay unchanged on retry. Typechecking,
495 unit tests and 14 compiled HTTP checks per selector pass; fixture state
is restored and temporary access revoked. Source changes remain uncommitted.
Recurring recovery scheduling and forced termination remain open. See the
[retry checkpoint](../checkpoints/stage3-hosted-delivery-retry-2026-11-30.md).

**Scheduler probe preparation (30 November 2026):** the prior hosted tracing
and manual retry work is committed as `e25f890`. Preview-only Cron/HTTP
extensions are enabled, and a bounded one-minute probe passed rollback-only
SQL setup using inert credentials. Automatic approval review rejected the live
temporary protection-JWT/recovery-signature transfer to Supabase Vault because
that exact destination lacks explicit owner approval. No scheduler or Vault
payload remains; test state was restored and temporary Vercel access revoked.
The reviewed scripts are ready, with actual scheduled invocation still open.
See the [probe review](../checkpoints/stage3-scheduler-probe-review-2026-11-30.md).

**Scheduled Preview recovery (30 November 2026):** after explicit approval of
the temporary JWT/signature transfer to Vault, the bounded Supabase Cron
probe recovered the saved synthetic reply with no manual drain request after
failure. pg_net records HTTP 200/one processed job, and Cloud API read-back
verifies three traces/16 observations. Attempt 2 has `reusedReply=true` and
zero model generations; claim and usage counts stay unchanged. The next Cron
tick removed the completed probe. The Vault entry, temporary access and test
state were cleared before the four-minute deadline; Production remains
Stage 2. No permanent scheduler is active. Forced termination and a permanent
recurring caller remain open. See the
[acceptance checkpoint](../checkpoints/stage3-scheduled-recovery-2026-11-30.md).

**Local process termination (30 November 2026):** GitHub run 15 passed for
`a67c4a7`. A new local-only crash rehearsal then killed its own compiled app
child after the reply checkpoint, verified the processing row and claim
survived in the isolated Preview database, and started a different child.
Recovery respected the real 180-second lease and reused the saved reply with
zero model calls or extra claims. LangGraph passes 15 HTTP checks; the normal
rehearsal retains 14 checks/six usage rows per selector. Typechecking and
495 unit tests per selector pass, and fixture state is restored. No deployed
Vercel process, Cloud exporter, scheduler or Production configuration changed.
The changes are uncommitted. Vercel termination behavior remains open; see the
[local termination checkpoint](../checkpoints/stage3-local-process-termination-2026-11-30.md).

**Stage 3 closeout (30 November 2026):** the original tracing and free category
evaluation requirements are accepted within the isolated synthetic Preview
scope. Hosted exporter rejection and timeout leave proposal, confirmation and
synthetic Slack work successful, with one claim and stable usage. The expiring
fault package is inactive; temporary access is revoked and normal Preview is
restored. Cleanup now verifies a fresh per-run actor rather than sharing the
seed accounts. The hardened local crash rehearsal respects the real job lease
and recovers with zero additional model calls. Typechecking, 498 unit tests,
43 PostgreSQL contracts and 19 HTTP contracts per selector pass, along with
36/36 category evaluation replies. Historical checkpoints above retain their
original evidence and test counts. Production remains Stage 2. A permanent
scheduler, live Slack/model-quality acceptance and actual Vercel process
termination are documented operational limits, not claims of this acceptance.
See the [closeout record](../checkpoints/stage3-closeout-2026-11-30.md).

**Stage 3 Production release (1 December 2026):** after the owner saved the
Langfuse Secret directly in Vercel, the CI-passed `fd2fc29` application package
was deployed to Production. All 66 remote source hashes match. Ten HTTP checks
pass, including real Admin login, signed Slack verification, read-only SOP
retrieval and signed empty-queue recovery. Cloud API read-back confirms both
the Production retrieval observation and a real owner-generated Slack trace:
seven observations, two live generations, `get_properties` and `delivered`.
The owner confirms the bot replied. The read-only smoke made no paid model
calls or business writes; the owner's live Slack request uses normal provider
billing. The existing Production scheduler remains active every minute, with
recent successful runs and no failures. See the
[release record](../migrations/stage3-production-2026-12-01.md).

- **Tracing:** add **Langfuse** (self-hosted or free cloud tier): every Slack request becomes a trace with the tool calls, retrieved chunks, tokens and latency.
- **Evals:** extend `run_evals.ts` to report per category: database questions, property claims, manual questions, "should refuse" cases. Track token usage and latency, as you did for maintain-ai (F084, F085).
- Save one Langfuse trace screenshot for the README.

## 4. New short-stay feature (week 3, first half) — your F189

Pick one; keep it small and finished:
- **Turnover tasks from bookings:** a bookings table (or a CSV/iCal import) with check-in/check-out times → StayCrew creates cleaning tasks for each changeover and posts them in Slack, with the deadline before the next check-in.
- **Guest-ready check:** before check-in, StayCrew asks the assigned cleaner to confirm a short checklist (from the RAG documents) and flags the host if it is not confirmed in time.

Add golden-set cases for the new feature.

## 5. Production: Docker, CI/CD, and portable hosting (week 3, second half)

- Extend the independently operated deployment delivered by the migration; do not defer ownership of hosting, credentials, or CI/CD until this step.
- **Docker:** extend the existing app image; `docker compose` locally with Postgres + pgvector.
- **CI (GitHub Actions):** retain TypeScript typechecking, Vitest unit tests, and the running-server contracts; add lint and golden-set evals (fail the build if accuracy drops below the v2 baseline). On `main`: build and push the image for the selected hosting target.
- **Application hosting:** **Vercel** serves the existing frontend and Fastify backend. Use Hobby if its usage limits and terms fit; verify durable state, cross-instance real-time updates, and Slack background execution before production cutover.
- **Database hosting:** **Supabase PostgreSQL**, starting with Free if production data size and availability needs fit its limits. Preserve existing data, login, roles, ranking, and claims. Supabase Auth is optional; Supabase Realtime is an option for updates. See [migration.md](migration.md).
- **Secrets:** keep the Slack signing secret, Claude key, session secret, and database connection string in private runtime/deployment configuration, never in the repo.
- **AWS, optional later:** treat AWS deployment as a separate learning or hosting decision; no AWS resources are required by the selected migration.
- Point the Slack Events API webhook at the verified new HTTPS URL.
- Document provider quotas, free-plan pause behavior, AI usage costs, and how to export data and shut down the deployment in the README. Set spending controls for any paid services before using them.
- Move off the course deployment (F191: you planned to move it). Keep the old URL until the new one is tested.

**Future client ownership (owner preference, 30 November 2026):** preserve this
personal learning project. For an independent client installation, prefer a
separate deployment under the client's organization, billing and service
credentials, using the stable application code and versioned migrations.
Seed or import only the client's approved data. Plan GitHub, Supabase, Vercel,
Slack, model-provider, Langfuse, domain and recovery-scheduler ownership together.
If handing over the existing installation instead, review provider transfer
requirements, backups, access, billing and integration checks before transfer.
This records future intent; no client migration or multi-tenant redesign is
authorized by this note.

## 6. Write-up (last evening)

README sections: what StayCrew does, current architecture and ownership, v1 vs v2 eval table, cost, what you would do differently next time. Describe the Vercel + Supabase deployment accurately once implemented; add LangGraph, RAG, pgvector, and Langfuse to the diagram only as implemented.

---

## Done when

- [x] Personal repository and deployment no longer depend on course-owned accounts, credentials, or infrastructure
- [x] Independent deployment verified with the existing course data imported and checked
- [x] `v1.0` tag and v1 eval numbers saved
- [x] pgvector RAG with source citations and an initial live review, deployed and verified on Production; remaining answer/retrieval quality issues are documented
- [x] LangGraph agent with typed tools, a local scripted v1 vs v2 comparison table and Production rollout; paid model-quality comparison remains separate
- [x] Langfuse traces and an eval script that runs in CI (synthetic acceptance and Production rollout complete; real owner-generated Slack model/tool/delivery trace and read-only retrieval ingestion verified; operational limits documented)
- [ ] One new short-stay feature (turnover tasks or guest-ready check) working end to end in Slack
- [x] Running on personally owned Vercel + Supabase projects, private runtime secrets configured, quotas and costs documented
- [ ] README with diagram, eval table, cost

## For your applications

When it is done, tell the agent the new URL, the eval numbers (v1 vs v2) and what you built. It will add facts in your words and update the gap facts: F156 (RAG), F211 (embeddings / vector search), F161 and F213 (frameworks, tracing), F162 (cloud deployment), F191 (where StayCrew is live). Nothing goes into a CV before it exists.
