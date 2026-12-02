# Cleaner Performance & Property Preference

Development guides, plans, and release records are indexed in [Engineering documentation](docs/README.md). Assistant source material is indexed in [Knowledge corpus](knowledge/README.md).

## What this is

This is an internal tool for one short-stay accommodation business. It has two
kinds of users: an Admin, who enters monthly review batches and manages the
property list, and a handful of Cleaners, who check their rank and claim the
properties they want to keep cleaning. Nobody outside that business will ever
have an account. There is no sign-up flow, no onboarding tour, no marketing
copy, because there is no stranger to market to.

StayCrewV2 runs on owner-managed Vercel and Supabase projects. The app is at
[staycrew-v2.vercel.app](https://staycrew-v2.vercel.app), with private accounts.
The owner manages the Slack app, Claude API access, Langfuse project, and
runtime credentials. Stage 4 is skipped for this release. Turnover tasks and
guest-ready checks are outside its scope. [Release roadmap](docs/plans/plan.md)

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
snapshot provide the migration baseline. [Hosted acceptance](docs/migrations/hosted-acceptance-2026-11-23.md) ·
[Durable state](docs/guides/serverless-state.md) · [Production release](docs/migrations/stage3-production-2026-12-01.md)

## Evaluation baseline

| Same 28 messages | Original v1 on SQLite | Migrated app on PostgreSQL |
| --- | ---: | ---: |
| Live Claude, frozen reply and state rubric | 26/28 | 25/28 |
| Scripted protocol replay | 28/28 | 28/28 |

All exact database state checks passed. Manual review identified four
refusal-wording false negatives and one unsupported inference about an unscored
cleaner. This migration comparison predates RAG and LangGraph. [Live comparison](docs/baselines/live-comparison-2026-11-23.md)

Stage 1 uses scope-filtered pgvector search, CPU multilingual E5 embeddings,
and a multilingual cross-encoder that checks excerpt relevance. The shared
corpus contains 31 chunks from six English cleaner SOP drafts approved for use
as fictional examples. Every signed-in Cleaner and Admin can search the general
SOPs. The source API limits property-specific documents to Admins and Cleaners
with a current claim. The assistant cites retrieved evidence, labels draft
sources, and acknowledges missing information. [SOP drafts](knowledge/cleaner-sops/README.md) ·
[Retrieval guide](docs/guides/property-documents.md)

Retrieval passed 15/15 positive English and Indonesian queries and 29/29 cases
including controls. A separate 12-case live Claude review found nine full
passes, one safe incomplete refusal, and two citation failures. Citation fixes
have scripted regression coverage. A later waiting-limit paraphrase found the
correct source. The original live cases await a recheck. [Retrieval evidence](evals/stage1/README.md) ·
[Live review](evals/stage1/live-review-2026-11-25.md) · [Waiting-limit follow-up](evals/stage1/manual-waiting-limit-2026-11-25.md)

The 25 November rollout passed 14 HTTP, authentication, and retrieval checks
without paid model calls. A cold retrieval took about 23 seconds on Vercel and
its repeat about half a second. [Production rollout](docs/migrations/stage1-rollout-2026-11-25.md)

## Assistant orchestration

Stage 2 is active in Production. Web and Slack share the `runAssistant`
interface. Set the backend environment variable
`ASSISTANT_ORCHESTRATION=langgraph` to select the request-scoped graph, or
`ASSISTANT_ORCHESTRATION=legacy` to select the Stage 1 loop. Unset means
`legacy`. Invalid values fail before a model request. [Stage 2 release](docs/migrations/stage2-production-2026-11-26.md)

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
[Stage 3 release](docs/migrations/stage3-production-2026-12-01.md), with
metadata/outcome-only capture and verified Cloud ingestion.

The SDK still uses a 20-second per-call timeout, zero retries, up to six model
requests and 1024 output tokens per request. The graph records usage once,
including prior successful requests if a later node fails. Local development
RAG diagnostics retain the same opt-in behavior. Web sources remain separate
metadata; Slack keeps plain-text citations. A failed graph request is never
automatically replayed through the legacy loop because a write may have committed.
Change the flag for subsequent requests to fall back.

The [Stage 2 comparison](evals/stage2/README.md) uses the unchanged 22-scenario,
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
to overwrite an existing destination. See [ADR 0010](docs/decisions/0010-langgraph-orchestration.md)
for implementation decisions and evidence limits.

## Evaluation and tracing (Stage 3)

Production traces in Langfuse Tokyo confirm authenticated SOP retrieval and
one owner-initiated Slack conversation. The Slack trace contains two live
Claude generations, a property-list tool call, and successful delivery.
Telemetry records allowlisted metadata, numeric usage, and outcome summaries.
[Production release evidence](docs/migrations/stage3-production-2026-12-01.md)

The Stage 3 evaluation uses isolated PostgreSQL, CPU SOP retrieval, and
scripted model replies. Both orchestration modes pass 7/7 database, 14/14 claim,
4/4 manual, and 11/11 refusal cases, with 36/36 matching replies and zero paid
calls. These scores measure application behavior under scripted inputs. The
live Claude evidence is limited to the migration baseline, Stage 1 sample,
and individual checks such as the Slack trace above. [Evaluation guide](evals/stage3/README.md) ·
[GitHub Actions run for `43964c5`](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/46519570647)

Isolated Preview checks covered exporter rejection and timeout, Slack delivery
failure, and scheduled recovery. The retry reused the saved reply with zero
additional model calls or claims. The process-termination rehearsal ran locally.
An external Slack send can still have an ambiguous outcome if the worker stops
before recording completion. [Stage 3 closeout](docs/checkpoints/stage3-closeout-2026-11-30.md) ·
[Tracing guide and synthetic demo](docs/guides/local-langfuse.md)

![Langfuse Cloud tree for the synthetic LangGraph proposal and confirmation](public/images/langfuse-stage3-langgraph-2026-11-28.png)

The screenshot shows two scripted requests through real proposal and
confirmation tools. The timings measure synthetic local execution.

## Release and operating costs

GitHub Actions verifies `main`. Releases are promoted manually in Vercel. The
runbook covers staging, smoke tests, application rollback, database export,
and service retirement. [Production runbook](docs/guides/production-cutover.md#routine-production-releases)

| Service | Cost basis and limits checked 2 December 2026 |
| --- | --- |
| Vercel Hobby | Free within plan eligibility and usage limits. [Plan limits](https://vercel.com/docs/plans/hobby) |
| Supabase Free | US$0 within plan limits, with 500 MB database capacity and two active projects. Free projects pause after a week of inactivity. [Pricing](https://supabase.com/pricing) |
| Langfuse Cloud Hobby | Free with 50,000 units per month and 30 days of data access. [Pricing](https://langfuse.com/pricing) |
| Claude API | Usage-based billing on the owner's account. Monitor actual spend in the provider console and set its spending controls before paid runs. [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) |

The live migration comparison cost an estimated US$0.49. The later 12-case
Stage 1 live review cost an estimated US$0.15. Those are run costs. Ongoing
Claude spend depends on traffic, model choice, and token usage. [Migration comparison](docs/baselines/live-comparison-2026-11-23.md) ·
[Stage 1 live review](evals/stage1/live-review-2026-11-25.md)

## What we would change next time

Set up isolated Preview fixtures and a tested rollback before the first hosted
release. Keep scripted behavior checks and live Claude evaluation separate
from the start, and include multilingual paraphrases in the initial retrieval
test set.

## Using StayCrew

Accounts are private and created by an Admin. Ask the owner for your account
and current application URL; credentials and workspace invitations are shared
privately. There is no public sign-up or shared demo password.

A new Cleaner starts normal with no preferred-property slots. The Admin can
set a rank to legend (5 slots) or awesome (3 slots), or submit monthly reviews
to apply the ranking rules. Cleaners can claim free properties and release
their own claims. Competing claims have exactly one winner.

For Slack, use the owner-managed workspace and channel. An Admin links each
Cleaner account to its Slack member ID. The bot proposes a change and waits
for a later confirmation before writing it. Unlinked members receive a request
to ask an Admin for account linking.

## What each person can do

**Cleaners** see the leaderboard, every property and who holds it, and their
own rank, score and free slots. They claim free properties and release their
own claims. A legend gets 5 slots, an awesome 3, a normal cleaner none, so a
new cleaner can't claim anything until their reviews (or the Admin) move them
up.

**The Admin** adds, edits and deletes properties and cleaner accounts, submits
the monthly review batch (typed in, or as a CSV), overrides a rank by hand,
and links a cleaner to their Slack account.

The full rule set, why it is drawn where it is, and where the server checks
each part is in
[`docs/decisions/0002-access-control.md`](docs/decisions/0002-access-control.md).

## Why claim a property at all

The claim system exists to reward good performance with something a cleaner
actually wants, rather than just a number on a leaderboard: first pick of
which properties they keep cleaning. A cleaner who's earned a good rank gets
to settle into properties they know, instead of a different unit every month.
That ownership is also expected to pay back to the business — a cleaner who
keeps the same unit tends to notice small problems earlier and take more
care of it than one rotating through a different property every batch.

## How the ranking works

A cleaner needs at least five reviews in the current period to be scored at
all. Their single lowest review is dropped and the rest are averaged. Scored
cleaners are sorted by score, then by review count, then by whose account
was created first:
the top 15 are legend, the next 10 awesome, everyone else (and everyone
unscored) normal. When a new batch demotes someone, they keep their earliest
claims up to the new cap and lose the rest (legend to awesome keeps slots
1–3 and drops 4 and 5).

## More than one way in

The same actions are reachable three ways: the pages, an assistant on the
home screen, and a Slack channel where a linked cleaner can ask for a property
in plain words. All three call the same functions on the server under the
caller's own account, so the rules above hold whichever one is used. The
assistant proposes a change and waits for a "yes" before anything is written.

Visible pages poll authenticated data every ten seconds. A changed snapshot
refreshes the page; returning to a hidden tab also refreshes immediately.

When two cleaners claim the same property at once, the database decides: the
first insert wins and the other cleaner is told "Property already claimed".
The reasoning is in
[`docs/decisions/0001-claim-race.md`](docs/decisions/0001-claim-race.md).

## Who did what

Every change anyone makes, and every attempt the server refuses, writes one
line to the server log naming the person, for example
`bob (cleaner) claim refused: property 4 "Lakeside Unit 4" (already-claimed) [web]`.
On the deployed app, inspect Vercel runtime logs and filter for `"audit":true`.

## What good means here

Good, for this app, is not "looks like a SaaS admin panel." A generic
dashboard template would actually be the wrong shape: it would spend effort
on things this business doesn't have (multi-tenant billing, a help centre,
a settings page nobody asked for) and under-spend on the two things that
actually matter — the ranking math being right, and a claimed property
staying claimed under two cleaners clicking at once.

The design draws on writing about software for small communities. Robin
Sloan's notes on building ["home-cooked" software](https://www.robinsloan.com/notes/home-cooked-app/)
for an audience of family and close friends argue that software scoped to a
small, known group can skip almost everything a public product needs and
spend that saved effort on fit instead. Anna Anthropy's
*Rise of the Videogame Zinesters* makes a parallel case for games built by
one person for a handful of players rather than a mass market: the point
isn't production value, it's that the maker can actually see who it's for.
Tom Critchlow's ["small b blogging"](https://tomcritchlow.com/2019/05/30/small-b-blogging/)
essay and Yancey Strickler's
["The Dark Forest Theory of the Internet"](https://onezero.medium.com/the-dark-forest-theory-of-the-internet-7dc3e68a7cb1)
both describe a retreat from broad-audience, public-internet software toward
small, legible spaces built for people who already know each other — which
is closer to what an internal cleaner-management tool actually is than
anything aimed at the open web.

So "good" here means: an Admin can run a monthly review batch and trust the
rank it produces without re-deriving the arithmetic by hand, and a Cleaner
can look at the property list and immediately tell what's theirs, what's
free, and what they lost out on by a few seconds. It does not mean polish
for polish's sake, and it does not mean generality the business doesn't need.

## What the tests enforce

The tests check the parts where "good" has one correct answer. Unit tests
next to the code in `src/` cover the scoring rule (drop-one-lowest, the
five-review floor), the 15/legend, 10/awesome leaderboard cut and its
tie-break, slot caps and which slots a demotion drops, the assistant's tools,
and that the who-did-what log names people and never carries a password.
`spec/` runs against the live server: a race for the same property only ever
has one winner and one broadcast, and the auth boundaries hold — an
admin-only route rejecting a cleaner session, a cleaner only ever acting on
their own picks. `pnpm check` runs both.

## What a person has to judge

Whether the leaderboard and pick screens are actually readable at a glance,
whether an error (a 409 on a claimed property, a rejected admin action) is
legible to the person who hit it, and whether the whole thing reads as a
tool built for five people rather than five thousand — none of that has a
single correct answer a test can assert. These need review with the people
using the app.

## Running it

Node 24 and pnpm, pinned in `mise.toml`.

```sh
pnpm install
SESSION_SECRET=... SEED_ADMIN_USERNAME=admin SEED_ADMIN_PASSWORD=... pnpm start
```

The server listens on port 8080. Set private `DATABASE_URL` to use PostgreSQL;
without it, SQLite remains in `data/app.db`.
PostgreSQL migrations, runtime-role setup, import and local checks are documented
in [docs/guides/postgresql.md](docs/guides/postgresql.md). The two `SEED_ADMIN_*` variables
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
Full design and threat notes: `docs/designs/2026-10-12-slack-integration-design.md`.
