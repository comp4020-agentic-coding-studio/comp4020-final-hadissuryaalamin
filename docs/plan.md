# StayCrew v2 — plan

**Primary objective:** make StayCrew an independently owned and operated personal project. Migrate the repository, hosting, database, AI credentials, Slack integration, secrets, deployment pipeline, and public URL out of the course setup. Complete and verify that migration before adding the v2 features below. See [the migration plan](migration.md) for the inventory, cutover sequence, and acceptance checks.

**Confirmed direction (22 November 2026):** move the frontend and Fastify backend to **Vercel**, migrate the existing course data from SQLite to **Supabase PostgreSQL**, and minimize recurring costs using suitable free plans. Keep the existing TypeScript app, plain frontend, Admin/Cleaner login, and business rules. Adapt state, Slack background work, and real-time updates for serverless execution. AWS/Lightsail is deferred. See [migration.md](migration.md) for costs, implementation stages, and acceptance checks.

**Current status (23 November 2026):** the independent Vercel/Supabase deployment is operational with the imported course data, owner-managed AI credentials, verified Admin login, Slack webhook and reply, and active queue recovery. The old Fly machine is stopped and retained for a separate retirement decision. See the [completed cutover record](migrations/production-cutover-2026-11-23.md). **Section 0 is complete**, including the [full live comparison](baselines/live-comparison-2026-11-23.md). Section 1, property documents and RAG, is next. Later product features remain unimplemented.

Take StayCrew from a live course assignment to a small production system: it answers questions from real documents (RAG), runs on an agent framework, is measured and traced, deploys itself through CI/CD, and covers more of the short-stay operation than cleaning.

**Original v1 starting point:** Node.js 24 + TypeScript + Fastify, SQLite through `better-sqlite3`, plain HTML/CSS/JavaScript, and WebSocket updates. The web assistant and signed Slack webhook called a shared Anthropic SDK tool loop. Existing tools read cleaner status, rankings, reviews, and property claims; writes used a proposal/confirmation flow. There was no bookings table, cleaning-job status model, PostgreSQL connection, or RAG implementation. Docker and GitHub Actions already existed, with deployment configured for the course Fly.io app. PostgreSQL and independent hosting are now implemented as recorded above; bookings, cleaning-job status, and RAG are still future work. The fact-bank references (F141, F142, F186, F187, F191, F200) are historical context and must not override the code's actual capabilities. The next product goal remains covering more of the short-stay operation (F189).

**Gaps it closes:** RAG and vector databases (F156, F211), LLM frameworks / agent SDKs (F161, F213), MLOps / production deployment, deploying to a cloud service (F162).
**Time:** the original v2 estimate was about 3 weeks of evenings (weeks 2–4 of the learning plan). Scope the Vercel/Supabase migration, database conversion, and serverless adaptations separately from the later v2 features.

> Implementation baseline: keep the existing TypeScript application and Vitest checks. Use TypeScript for the agent and eval runner; a local Python embedding worker is an optional, separately documented choice. Record any database or other stack change in `docs/decisions/` before implementing it, as required by `CLAUDE.md`.

---

## 0. Baseline first (evening 1)

Progress through 23 November 2026: the `v1.0` tag, existing application checks,
22 synthetic assistant scenarios (28 messages), a replay/live eval runner,
and WAL-aware SQLite backup tooling are in place. The private personal repository
now retains the existing history and tags. The [authoritative Fly backup](backups/fly-v1-2026-11-22.md)
has been captured, downloaded with explicit destination approval, verified,
and restored into an isolated copy. The [baseline record](baselines/v1.md)
distinguishes the initial protocol replay from the later live model evaluation.
The [PostgreSQL implementation](migrations/postgresql-2026-11-22.md) now includes
the schema, importer, async runtime, production-data rehearsal, and real
concurrency checks. [Durable proposals, Slack jobs, and browser polling](serverless-state.md)
are implemented and verified locally. Hosted lifecycle, scheduling, Preview acceptance,
and Production cutover are complete; see the cutover record above.

The full **live** comparison is complete: original v1 SQLite scored **26/28**
and migrated PostgreSQL **25/28**, using the same synthetic messages and model.
All exact state checks passed. The [reviewed report](baselines/live-comparison-2026-11-23.md)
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

- **Content:** house manuals, cleaning checklists, linen/key locations, house rules, check-in instructions. Use real ones if you have permission from the property owner; otherwise write realistic sample documents and say so in the README.
- **Store:** after the hosting migration has moved the app to Supabase PostgreSQL and verified the existing data and claim-race behavior, enable `pgvector`. Table `doc_chunks(id, property_id, source, chunk_text, embedding vector)`.
- **Ingestion script:** load files → split into chunks (try ~300–500 tokens, small overlap) → embed → insert. Keep `property_id` and `source` on every chunk.
- **Embeddings:** start with a Hugging Face sentence-transformer (e.g. a small `all-MiniLM`-type model, runs on CPU) so it ties in with your HF practice; note it can be swapped for an API embedding later.
- **Retrieval:** filter by `property_id` first, then vector similarity, top-k = 3–5. Return the chunk text **and its source**.
- **Answer rule:** the bot quotes the source ("From: Unit 4 house manual") and says "I don't know" when nothing relevant is found.
- **Measure:** add the manual questions to the golden set; report retrieval hit rate (did the right chunk come back?) and answer correctness.

## 2. Agent on LangGraph (week 2, first half)

- Rebuild the agent loop as a **LangGraph** graph:
  - tools: preserve the existing role-scoped read tools, `propose_*`, `execute_pending_action`, and `cancel_pending_action`; add `search_manuals` for RAG. Add job-status and turnover tools only after their data model exists in step 4.
  - nodes: understand request → pick tool(s) → check result → reply in Slack
- Keep **guardrails**: typed tool inputs with runtime validation in TypeScript, only allowed actions, ask for confirmation before changing property claims.
- Keep v1 (direct API calls) runnable behind a flag, and run the golden set on both. Write the comparison in the README: accuracy, latency, tokens.

## 3. Evaluation and tracing (week 2, second half)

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

## 6. Write-up (last evening)

README sections: what StayCrew does, current architecture and ownership, v1 vs v2 eval table, cost, what you would do differently next time. Describe the Vercel + Supabase deployment accurately once implemented; add LangGraph, RAG, pgvector, and Langfuse to the diagram only as implemented.

---

## Done when

- [x] Personal repository and deployment no longer depend on course-owned accounts, credentials, or infrastructure
- [x] Independent deployment verified with the existing course data imported and checked
- [x] `v1.0` tag and v1 eval numbers saved
- [ ] pgvector RAG over property documents, answers cite their source
- [ ] LangGraph agent with typed tools; v1 vs v2 comparison table
- [ ] Langfuse traces and an eval script that runs in CI
- [ ] One new short-stay feature (turnover tasks or guest-ready check) working end to end in Slack
- [x] Running on personally owned Vercel + Supabase projects, private runtime secrets configured, quotas and costs documented
- [ ] README with diagram, eval table, cost

## For your applications

When it is done, tell the agent the new URL, the eval numbers (v1 vs v2) and what you built. It will add facts in your words and update the gap facts: F156 (RAG), F211 (embeddings / vector search), F161 and F213 (frameworks, tracing), F162 (cloud deployment), F191 (where StayCrew is live). Nothing goes into a CV before it exists.
