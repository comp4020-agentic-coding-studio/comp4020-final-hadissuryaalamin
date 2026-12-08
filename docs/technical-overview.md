# StayCrew architecture and developer setup

This guide covers the deployed application, evaluation results, operating costs, and local setup. Start with the [StayCrew overview](../README.md) for the day-to-day workflows.

## Production architecture

```mermaid
flowchart LR
    WEB[Admin and Cleaner web app] --> API[Fastify on Vercel]
    SLACK[Slack app] <-->|Signed events and threaded replies| API
    API --> AGENT[LangGraph assistant]
    AGENT <--> CLAUDE[Claude API]
    AGENT --> RAG[CPU SOP retrieval]
    API <--> DB[Supabase PostgreSQL and pgvector]
    RAG --> DB
    CRON[Supabase Cron] -->|Signed Slack recovery| API
    API --> TRACE[Langfuse Cloud traces]
```

PostgreSQL stores confirmations and Slack jobs across function instances.
Hosted browsers poll for updates. The `v1.0` Git tag and original Fly/SQLite
snapshot provide the migration baseline. [Hosted acceptance](migrations/hosted-acceptance-2026-11-23.md) ·
[Durable state](guides/serverless-state.md) · [Production release](migrations/stage3-production-2026-12-01.md)

## Evaluation baseline

| Same 28 messages | Original v1 on SQLite | Migrated app on PostgreSQL |
| --- | ---: | ---: |
| Live Claude, frozen reply and state rubric | 26/28 | 25/28 |
| Scripted protocol replay | 28/28 | 28/28 |

All exact database state checks passed. Manual review identified four
refusal-wording false negatives and one unsupported inference about an unscored
cleaner. This migration comparison predates RAG and LangGraph. [Live comparison](baselines/live-comparison-2026-11-23.md)

Stage 1 uses scope-filtered pgvector search, CPU multilingual E5 embeddings,
and a multilingual cross-encoder that checks excerpt relevance. The shared
corpus contains 31 chunks from six English cleaner SOP drafts approved for use
as fictional examples. Every signed-in Cleaner and Admin can search the general
SOPs. The source API limits property-specific documents to Admins and Cleaners
with a current claim. The assistant cites retrieved evidence, labels draft
sources, and acknowledges missing information. [SOP drafts](../knowledge/cleaner-sops/README.md) ·
[Retrieval guide](guides/property-documents.md)

Retrieval passed 15/15 positive English and Indonesian queries and 29/29 cases
including controls. A separate 12-case live Claude review found nine full
passes, one safe incomplete refusal, and two citation failures. Citation fixes
have scripted regression coverage. A later waiting-limit paraphrase found the
correct source. The original live cases await a recheck. [Retrieval evidence](../evals/stage1/README.md) ·
[Live review](../evals/stage1/live-review-2026-11-25.md) · [Waiting-limit follow-up](../evals/stage1/manual-waiting-limit-2026-11-25.md)

The 25 November rollout passed 14 HTTP, authentication, and retrieval checks
without paid model calls. A cold retrieval took about 23 seconds on Vercel and
its repeat about half a second. [Production rollout](migrations/stage1-rollout-2026-11-25.md)

## Assistant orchestration

Stage 2 is active in Production. Web and Slack share the `runAssistant`
interface. Set the backend environment variable
`ASSISTANT_ORCHESTRATION=langgraph` to select the request-scoped graph, or
`ASSISTANT_ORCHESTRATION=legacy` to select the Stage 1 loop. Unset means
`legacy`. Invalid values fail before a model request. [Stage 2 release](migrations/stage2-production-2026-11-26.md)

```mermaid
flowchart TD
    START([START]) --> MODEL[call_model]
    MODEL -->|Tool calls| TOOLS[run_tools]
    MODEL -->|No tool calls| FINAL[finalize]
    TOOLS -->|Model calls below 6| MODEL
    TOOLS -->|Model calls reached 6| FINAL
    FINAL --> END([END])
```

Both implementations use the same prompt assembly, role-scoped business tools,
proposal store, retrieval and citation guard. Confirmations remain bound to the
proposal version captured from the database at request start. History, documents
and graph state grant no authorization. The explicit-yes interpretation remains
prompt-directed, as in Stage 1; LangGraph does not provide a semantic consent
validator. No persistent graph memory or new approval system is enabled.
Langfuse is opt-in. Production telemetry is enabled in the
[Stage 3 release](migrations/stage3-production-2026-12-01.md), with
metadata/outcome-only capture and verified Cloud ingestion.

The SDK still uses a 20-second per-call timeout, zero retries, up to six model
requests and 1024 output tokens per request. The graph records usage once,
including prior successful requests if a later node fails. Local development
RAG diagnostics retain the same opt-in behavior. Web sources remain separate
metadata; Slack keeps plain-text citations. A failed graph request is never
automatically replayed through the legacy loop because a write may have committed.
Change the flag for subsequent requests to fall back.

The [Stage 2 comparison](../evals/stage2/README.md) uses the unchanged 22-scenario,
28-message golden set and separate synthetic fixtures per implementation:

| Measurement, 26 November 2026 | Stage 1 loop | LangGraph |
|---|---:|---:|
| SQLite scripted reply/state contracts | 28/28 | 28/28 |
| PostgreSQL scripted reply/state contracts | 28/28 | 28/28 |
| Exact reply agreement between implementations | 28/28 | 28/28 |
| Local SQLite replay median / p95 | 3 / 5 ms | 6 / 9 ms |
| Local PostgreSQL replay median / p95 | 9 / 18 ms | 12 / 19 ms |
| Live model accuracy | Not measured | Not measured |
| Live token use / cost | Not measured | Not measured |

These timings measure local scripted protocol execution, including application
work, not Claude inference or hosted latency. One sequential run is not a
controlled performance benchmark. Scripted usage is not real token efficiency.
The frozen v1 reports and Stage 1 live findings remain unchanged. Run the free
comparison with `pnpm eval:stage2`; each run writes a new report and refuses
to overwrite an existing destination. See [ADR 0010](decisions/0010-langgraph-orchestration.md)
for implementation decisions and evidence limits.

## Evaluation and tracing (Stage 3)

Production traces in Langfuse Tokyo confirm authenticated SOP retrieval and
one owner-initiated Slack conversation. The Slack trace contains two live
Claude generations, a property-list tool call, and successful delivery.
Telemetry records allowlisted metadata, numeric usage, and outcome summaries.
[Production release evidence](migrations/stage3-production-2026-12-01.md)

The Stage 3 evaluation uses isolated PostgreSQL, CPU SOP retrieval, and
scripted model replies. Both orchestration modes pass 7/7 database, 14/14 claim,
4/4 manual, and 11/11 refusal cases, with 36/36 matching replies and zero paid
calls. These scores measure application behavior under scripted inputs. The
live Claude evidence is limited to the migration baseline, Stage 1 sample,
and individual checks such as the Slack trace above. [Evaluation guide](../evals/stage3/README.md) ·
[GitHub Actions run for `43964c5`](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/46519570647)

Isolated Preview checks covered exporter rejection and timeout, Slack delivery
failure, and scheduled recovery. The retry reused the saved reply with zero
additional model calls or claims. The process-termination rehearsal ran locally.
An external Slack send can still have an ambiguous outcome if the worker stops
before recording completion. [Stage 3 closeout](checkpoints/stage3-closeout-2026-11-30.md) ·
[Tracing guide and synthetic demo](guides/local-langfuse.md)

![Langfuse Cloud tree for the synthetic LangGraph proposal and confirmation](../public/images/langfuse-stage3-langgraph-2026-11-28.png)

The screenshot shows two scripted requests through real proposal and
confirmation tools. The timings measure synthetic local execution.

## Release and operating costs

Open a pull request for a protected Vercel Preview. GitHub requires the
application checks and secret scan to pass before merging to `main`. Vercel
releases the merge automatically. The runbook covers smoke tests, rollback,
database export, and service retirement. [Production runbook](guides/production-cutover.md#routine-production-releases)

| Service | Cost basis and limits checked 2 December 2026 |
| --- | --- |
| Vercel Hobby | Free within plan eligibility and usage limits. [Plan limits](https://vercel.com/docs/plans/hobby) |
| Supabase Free | US$0 within plan limits, with 500 MB database capacity and two active projects. Free projects pause after a week of inactivity. [Pricing](https://supabase.com/pricing) |
| Langfuse Cloud Hobby | Free with 50,000 units per month and 30 days of data access. [Pricing](https://langfuse.com/pricing) |
| Claude API | Usage-based billing on the owner's account. Monitor actual spend in the provider console and set its spending controls before paid runs. [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) |

The live migration comparison cost an estimated US$0.49. The later 12-case
Stage 1 live review cost an estimated US$0.15. Those are run costs. Ongoing
Claude spend depends on traffic, model choice, and token usage. [Migration comparison](baselines/live-comparison-2026-11-23.md) ·
[Stage 1 live review](../evals/stage1/live-review-2026-11-25.md)

## What we would change next time

Set up isolated Preview fixtures and a tested rollback before the first hosted
release. Keep scripted behavior checks and live Claude evaluation separate
from the start, and include multilingual paraphrases in the initial retrieval
test set.

## Tools: Stocktake and delivery

StayCrew is a hub of tools. The registry in `src/tools/registry.ts` lists them, `/tools.html` shows the ones a person may open, and the sidebar shows only the pages of the tool they are in. Cleaner performance is the first tool and Stocktake and delivery the second. Account roles stay `admin` and `cleaner`. Opening Stocktake and delivery takes a grant in `tool_access` that an Admin gives on the Cleaners page, and anyone holding it is an SR Buddy; Admins pass without one. Every route sits behind `requireTool(db, "stocktake-delivery")`, and the catalogue, ordering and placing routes also need an Admin.

An SR Buddy starts a Stock or Capital Linen count. Only one count per type can be open, and the counter is the signed-in person, never a typed name. The page shows today's scheduled count but never blocks an off-schedule one. Each item saves as it is counted. Finishing freezes the count, works out the shortfall (`par − counted`, never below zero, items with no par left out), builds one request order per supplier (items with no supplier go under "Unassigned"), and posts each to the Slack channel in the same step, with no preview. Each order keeps its Slack message timestamp so the app and the thread point at each other. If Slack is unreachable the order stays `draft` and `POST /api/orders/:id/request` sends it again. An Admin sets the ordered quantities and marks an order `placed`; the app never buys anything. Anyone with the grant records deliveries against a placed order. Received and outstanding quantities are always summed from the delivery rows and never stored, a delivery cannot exceed what is outstanding, and an order becomes `received` when every line is complete. Soiled-linen reports are recorded on their own and change no count, order or delivery.

The assistant answers what is running low and what is still on order with two read-only tools, `get_low_stock` and `get_open_orders`; a person without the grant gets the same refusal the page gives. Open screens are told about changes over the WebSocket (`stock-count`, `stock-session`, `stock-order`, `stock-items`, `soiled-linen`, `tool-access`).

`pnpm stock:import` loads the catalogue from two tab-separated files in `data/import/` (client data, so Git ignores them) and is safe to run again: it fills in details an Admin has left empty and never overwrites what an Admin has edited. The tables are in `src/db/schema.ts` for SQLite and `supabase/migrations/20261208*.sql` for PostgreSQL; `pnpm check:postgres` covers the PostgreSQL migrations and the lockout from the Supabase Data API roles. [Design](designs/2026-12-08-stocktake-delivery-design.md) · [Plan](plans/2026-12-08-stocktake-delivery-plan.md) · [HTTP and WebSocket checks](../spec/README.md)

## Business rules and checks

The business design describes the review scoring rules, rank cutoffs, property claim limits, and how rank changes affect claims. The access and concurrency decisions document the rules shared by the web app and the Slack assistant. Application changes and refused actions appear in the Vercel runtime logs. Filter for `"audit":true` to review those events. [Business design](designs/2026-10-05-cleaner-performance-system-design.md) · [Access control](decisions/0002-access-control.md) · [Concurrent claims](decisions/0001-claim-race.md) · [HTTP and WebSocket checks](../spec/README.md)

## Running it

Node 24 and pnpm, pinned in `mise.toml`.

```sh
pnpm install
SESSION_SECRET=... SEED_ADMIN_USERNAME=admin SEED_ADMIN_PASSWORD=... pnpm start
```

The server listens on port 8080. Set private `DATABASE_URL` to use PostgreSQL;
without it, SQLite remains in `data/app.db`.
PostgreSQL migrations, runtime-role setup, import and local checks are documented
in [docs/guides/postgresql.md](guides/postgresql.md). The two `SEED_ADMIN_*` variables
create the first Admin on an empty database; after that the Admin creates
everyone else. The assistant needs `ANTHROPIC_AUTH_TOKEN`; Slack needs
`SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` and `SLACK_CHANNEL_ID`. Configure
these as private deployment environment variables, along with a stable
`SESSION_SECRET` so sign-ins survive a restart.

`pnpm check` runs the typecheck, the unit tests, and `spec/` against a server
already running on port 8080, or at `APP_URL`. `pnpm check:postgres` provisions
a temporary database and runs database checks plus those HTTP/WebSocket contracts
against the PostgreSQL app. Application CI runs typechecking, unit tests,
PostgreSQL/HTTP contracts with both orchestration modes, and the Stage 3 scripted
evaluation. A separate workflow scans for committed secrets. The Vercel release
is recorded in the migration guides.

## Setting up the assistant (LLM)

The assistant is a thin wrapper (`src/assistant/client.ts`) around the
Anthropic API, given a small set of read/propose tools (`get_my_status`,
`get_leaderboard`, `get_properties`, `propose_claim_property`,
`propose_release_property`, `execute_pending_action`,
`cancel_pending_action`) — see `docs/designs/` for the original
design. To run it:

1. Create an owner-managed Anthropic API key.
2. Configure the following environment variables:
   - `ANTHROPIC_AUTH_TOKEN` — the API key.
   - `ANTHROPIC_BASE_URL` — optional custom API endpoint; omit for direct Anthropic access.
   - `ANTHROPIC_MODEL` — optional, defaults to `claude-sonnet-5`.
3. Apply the variables to the intended deployment environment and redeploy.

No key set → the chat still loads but every message gets a legible
"Could not reach the assistant right now" reply instead of a crash; the
manual pages and buttons keep working regardless.

## Setting up the Slack connection

The Slack channel is a second entry point into the same assistant — a
linked Cleaner can ask for a property in plain words there instead of the
in-app chat. It is cleaner-only (never admin) and uses the same
propose-then-confirm flow, so nothing executes on the first message.

1. Create an owner-managed Slack workspace and a Slack App in it.
2. Under **Event Subscriptions**, point the Request URL at
   `https://<your-app-domain>/api/slack/events` and subscribe to
   `message.channels`. Slack calls this once to verify it (the app answers
   the `url_verification` challenge automatically).
3. Under **OAuth & Permissions**, add the `chat:write` bot scope and
   install the app to the workspace.
4. Create (or reuse) a channel, invite the bot to it, and copy its channel
   ID.
5. Configure `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, and `SLACK_CHANNEL_ID`
   as private deployment environment variables, then redeploy.
6. In `admin.html`, open a cleaner's edit form and set their Slack user ID
   (an Admin does this per cleaner — no self-service linking). Only a
   linked cleaner's messages get a reply; everyone else gets a "Slack
   account isn't linked — ask an Admin" thread reply.

Every request is verified against `SLACK_SIGNING_SECRET` (HMAC over the
raw body, rejecting anything older than 5 minutes) before anything runs.
[Slack integration design and threat notes](designs/2026-10-12-slack-integration-design.md)
