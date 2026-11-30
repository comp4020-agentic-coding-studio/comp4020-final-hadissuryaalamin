# Cleaner Performance & Property Preference

Development guides, plans, and release records are indexed in [Engineering documentation](docs/README.md). Assistant source material is indexed in [Knowledge corpus](knowledge/README.md).

## What this is

This is an internal tool for one short-stay accommodation business. It has two
kinds of users: an Admin, who enters monthly review batches and manages the
property list, and a handful of Cleaners, who check their rank and claim the
properties they want to keep cleaning. Nobody outside that business will ever
have an account. There is no sign-up flow, no onboarding tour, no marketing
copy, because there is no stranger to market to.

StayCrewV2 targets independently owned Vercel + Supabase hosting. Its application
address is [staycrew-v2.vercel.app](https://staycrew-v2.vercel.app); accounts are
private. The [setup and release record](docs/guides/production-cutover.md) documents
which deployment and data transfer have been verified, and how to recover or
roll back. The original Fly/SQLite baseline is retained as the migration
source and recovery reference.

The app now supports PostgreSQL, durable confirmations and Slack jobs, and
browser polling across instances. See the [migration status](docs/plans/migration.md),
[PostgreSQL guide](docs/guides/postgresql.md), [durable-state guide](docs/guides/serverless-state.md),
and [hosted acceptance](docs/migrations/hosted-acceptance-2026-11-23.md).
The original application baseline remains in the v1.0 Git tag.

The [live baseline comparison](docs/baselines/live-comparison-2026-11-23.md)
records 26/28 frozen-rubric passes for original v1 and 25/28 for migrated
PostgreSQL, with all exact state checks passing. Manual review separates
refusal-wording false negatives from an unsupported inference about an unscored
cleaner. The subsequent free protocol replay passed 28/28 per variant.

Stage 1 document RAG is live on the existing web application, with
scope-filtered pgvector search and CPU multilingual E5 embeddings. A local
multilingual cross-encoder checks retrieved excerpts for relevance. The shipped English
documents are six [cleaner SOP drafts](knowledge/cleaner-sops/README.md), replacing
the invented Unit 1/Unit 2 manuals. The owner approved publishing these drafts
as fictional examples; real operating-policy approval remains pending. General SOPs are searchable by every signed-in
Cleaner/Admin, including Cleaners without claims. Property-specific documents
still require Admin access or the current Cleaner's claim. Manual answers require source citations and fictional labels, and
acknowledge missing information. The unscored-cleaner tool now includes its
actual active-period review count. See the [implementation/runbook](docs/guides/property-documents.md)
and [separate retrieval evidence](evals/stage1/README.md): 15/15 positive retrieval
hits across English/Indonesian queries and 29/29 including controls. An approved
[12-case live Claude review](evals/stage1/live-review-2026-11-25.md) found 9 full
passes, 1 safe but incomplete refusal and 2 citation failures, costing an estimated
US$0.152464. Citation fixes have free regression coverage; their live answer-model
recheck and a waiting-limit retrieval miss remain open. On 25 November, the
approved [Production rollout](docs/migrations/stage1-rollout-2026-11-25.md)
installed pgvector and 31 shared chunks from six SOPs in Supabase. Fourteen
public HTTP/auth/retrieval checks passed, including real CPU inference on Vercel,
with no paid answer-model calls during rollout. A measured cold retrieval took
about 23 seconds and its repeat about 0.5 seconds; new instances can be cold again.

## Assistant orchestration

Stage 2 is implemented and verified locally. Web and Slack keep the shared
`runAssistant` interface. Set the backend environment variable
`ASSISTANT_ORCHESTRATION=langgraph` to select the request-scoped graph, or
`ASSISTANT_ORCHESTRATION=legacy` to select the Stage 1 loop. Unset means
`legacy`; an invalid value fails before a model request. A Production release
can explicitly enable LangGraph through backend configuration. See the
[Stage 2 release record](docs/migrations/stage2-production-2026-11-26.md)
for the deployed artifact and verification limits.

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

Stage 3 is accepted for the isolated synthetic Preview scope. The
[closeout record](docs/checkpoints/stage3-closeout-2026-11-30.md) maps the
requirements to evidence, including hosted exporter rejection/timeout,
durable recovery and the remaining operational limits. Stage 3 is now
[deployed to Production](docs/migrations/stage3-production-2026-12-01.md).
Both authenticated SOP retrieval and a real owner-generated Slack conversation
reached Langfuse Tokyo. The Slack trace verifies two live model generations,
the property-list tool and successful bot delivery.

The separate [versioned category evaluation](evals/stage3/README.md) runs free
scripted checks against isolated PostgreSQL and CPU SOP retrieval. Both modes
pass database 7/7, claims 14/14, manual 4/4 and refusal controls 11/11, with
36/36 exact reply pairs. The workflow tests both selectors and retains scripted
reports as artifacts. [GitHub CI run 13](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/46311084391)
passed for commit `248c17d`; its downloaded report confirms these scores and
all 71 recorded input hashes match that commit. See the
[CI evidence and hosted verification plan](docs/checkpoints/stage3-ci-hosted-preflight-2026-11-30.md).
Frozen cases, rubric and historical live results remain
unchanged. Scripted scores do not measure live model accuracy.

The opt-in Langfuse instrumentation covers requests, direct SDK calls, tools,
retrieval and finalization, plus Slack job/delivery and bounded lifecycle
handling. Only allowlisted metadata, numeric usage/evidence and generated
outcome summaries are recorded, without raw conversations, tool payloads,
document text or credentials.
On 28 November, a local synthetic proposal/confirmation demonstration reached
Langfuse Cloud Hobby in Tokyo. API read-back verified two traces with 11 nested
observations per selector, including model generations and both claim tools.
The owner-provided screenshot below confirms the LangGraph trace tree in the
Cloud UI. Legacy is API-verified; its UI was not separately reviewed.
On 30 November, the isolated Vercel Preview also passed normal-path tracing
checks: proposal, confirmation, cited SOP retrieval and simulated Slack delivery,
with 23 observations across four traces verified through the Cloud API.
Hosted synthetic failed-send recovery also passed: after the natural 30-second
backoff, the worker reused its saved reply without another claim or model call.
See the [retry checkpoint](docs/checkpoints/stage3-hosted-delivery-retry-2026-11-30.md).
An owner-approved bounded Supabase Cron probe then recovered the saved reply
automatically, with no manual drain request or new model generation. Its job
and temporary credentials were removed; see the
[scheduled-recovery checkpoint](docs/checkpoints/stage3-scheduled-recovery-2026-11-30.md).
A compiled local process-termination rehearsal also preserved the claim and
saved reply in the Preview database, then recovered after the real job lease
expired with zero new model calls. See the
[local crash checkpoint](docs/checkpoints/stage3-local-process-termination-2026-11-30.md).
A separate ten-minute Vercel acceptance package verified exporter HTTP rejection
and timeout while proposal, confirmation and a synthetic Slack job still
succeeded without repeated claims or usage. That package has expired, its
temporary access is revoked, and the normal Preview alias is restored.
A permanent recurring caller and actual Vercel process termination are outside
the synthetic Preview acceptance. The existing Production recovery scheduler
is active every minute and was retained for the Stage 3 release. See the [hosted checkpoint](docs/checkpoints/stage3-hosted-tracing-2026-11-30.md),
[local setup](docs/guides/local-langfuse.md) and the
[observed trace example](docs/checkpoints/stage3-cloud-ingestion-2026-11-28.md).

![Langfuse Cloud tree for the synthetic LangGraph proposal and confirmation](public/images/langfuse-stage3-langgraph-2026-11-28.png)

Two scripted messages execute real proposal/confirmation tools. The screenshot
shows one evaluation wrapper and two nested requests, each with model, tool,
model and finalization observations. Its timings are synthetic local execution,
not Claude inference performance.

This is the original connectivity screenshot. New runs since 30 November add
readable labels such as `Claim proposal: proposal_created`,
`Confirm claim: claim_created` and `Slack reply: delivery_failed`, with generated
Preview outputs. The updated synthetic demo deliberately fails one delivery,
then reuses the saved reply without another claim or model call. Both
17-observation traces were verified through the Cloud API; their new UI has not
yet been visually reviewed. See [how to read the trace](docs/guides/local-langfuse.md#reading-the-new-trace)
and the [outcome checkpoint](docs/checkpoints/stage3-readable-outcomes-2026-11-30.md).

For learning, the owner-approved `pnpm trace:stage3 --show-demo-io` command
also shows the fixed synthetic demo's prompts, model payloads, tool arguments,
results and fake delivery details, with credentials redacted. Ordinary app
startup and the default command retain the metadata/outcome-only policy. See
[temporary synthetic IO capture](docs/guides/local-langfuse.md#temporary-full-synthetic-preview-mode)
for the fields, limits and return-to-default command. Already exported debug
traces remain in Cloud until separately removed.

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
