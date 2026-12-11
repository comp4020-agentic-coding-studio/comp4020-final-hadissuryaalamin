# StayCrew project structure refactoring plan

Implemented on 1 December 2026. All four stages are complete in the working tree.

The [feature index](../features/README.md) shows the current module locations. The layout below records the original refactor.

The shared business operations now live in `claims/`, `cleaners/`, `properties/`, and `reviews/`. HTTP routes, assistant tools, database result types, evaluation fixtures, and recovery scripts use those modules. Assistant prompt assembly and the legacy loop have dedicated modules. Tool schemas, read handlers, proposal handlers, and confirmation handlers live under `assistant/tools/`, with `assistant/tools.ts` retaining the public import path. `app.ts` accepts an explicit database and optional telemetry, and `server.ts` owns runtime initialization. The sections below record the starting findings and implementation sequence.

Verification completed with the pinned Node 24.21.0 runtime and installed dependencies.

| Check | Result |
| --- | --- |
| TypeScript typecheck | Passed |
| Unit suite, including compiled Node/Vercel runtime checks and the new factory import regression | 499/499 for each orchestration mode |
| PostgreSQL integration tests | 43/43 for each orchestration mode |
| HTTP and WebSocket contracts against disposable PostgreSQL | 17/17 for each orchestration mode |
| Stage 2 SQLite replay | 28/28 matching replies and passing state contracts |
| Stage 3 PostgreSQL evaluation with CPU retrieval | 36/36 per mode, with 36/36 matching replies |

The Stage 3 category totals per mode are database 7/7, claims 14/14, manual 4/4, and refusal 11/11. The evaluation runners hash all runtime modules, including the extracted files. An implementation comparison also verified that the moved business functions, proposal handlers, prompt builder, and tool schemas match the starting implementation. Local verification logs are under `data/logs/refactor-*.log`, and fresh evaluation reports are under `data/evals/stage2/` and `data/evals/stage3/`. These checks use disposable fixtures and scripted model responses. Hosted deployment and live provider behavior require their own release verification.

**Start with property claims.** Today, changing a claim rule means editing an HTTP route module even when the caller is the assistant on Slack. Move claims into a module that both callers can use. Once the existing tests establish that this works for one operation, apply the same pattern to other operations shared across channels.

The target is a single Fastify application with explicit module boundaries and the same user-visible behavior. This plan covers the repository at commit `72ae6a8`. The product roadmap and Stage 3 release history are documented separately. [Product plan](plan.md) · [Stage 3 release record](../migrations/stage3-production-2026-12-01.md)

## Where the current structure makes changes difficult

| Current dependency | Maintenance impact |
| --- | --- |
| Assistant tools import `claimProperty` from the cleaner routes and `applyReviewBatch` from the admin routes. The PostgreSQL repository also imports claim result and review input types from those route modules. [Assistant tools](../../src/assistant/tools.ts) · [Current Preferred Property PostgreSQL operations](../../src/features/preferred-property/postgres.ts) | HTTP modules define contracts used by storage, assistant tools, and evaluation runners. A change to a claim result requires tracing callers across all three. |
| `client.ts` builds prompts, creates the Anthropic client, selects the orchestration mode, and runs the legacy loop. `tools.ts` defines tool schemas, checks roles, parses input, and executes proposals. [Assistant client](../../src/assistant/client.ts) · [Tools](../../src/assistant/tools.ts) | A reviewer moving tool code must also check which instructions reach the model, which tools a cleaner can see, and when a proposal can execute. |
| The module exporting `buildApp` also creates an application instance, exports the Vercel handler, and can start a listener on import. The database module creates its connection on import. [Server](../../src/server.ts) · [Database](../../src/db/index.ts) | Tests and scripts that only need to assemble an app depend on environment setup and import order. [Local RAG script](../../scripts/dev-rag.ts) |

## Proposed module layout

```text
src/
  server.ts                 # Node/Docker entry point and default Vercel handler
  app.ts                    # buildApp({ db, telemetry }) and plugin registration
  api/                      # HTTP sessions, request validation, status codes, and responses
  claims/                   # Claim and release operations, results, and refusal reasons
  cleaners/                 # Cleaner status and leaderboard queries
  properties/               # Property listings, labels, and creation
  reviews/                  # Review batches and period summaries
  ranking/                  # Pure score, rank, and slot-capacity calculations
  db/                       # Backend-specific connections, queries, and transactions
  assistant/
    client.ts               # Shared runAssistant entry point for web and Slack
    prompt.ts               # Instructions and per-turn context assembly
    graph.ts                # LangGraph orchestration
    legacy.ts               # Legacy orchestration loop
    tools/                  # Per-role tool registration, dispatch, and handlers
  rag/                      # Document retrieval and answer citation checks
  slack/                    # Jobs, reply delivery, and recovery
```

A web claim follows `POST /api/picks → claimProperty → database transaction`. The assistant calls the same `claimProperty` after the user confirms a proposal. The route maps the result to an HTTP response, and the tool uses it to compose a reply. Both share the claim result type. Each database backend owns its SQL and locking.

## Implementation order

### PR 1 · Extract claims and releases from HTTP

Move `claimProperty`, `releaseProperty`, and their result types from `api/cleaner.ts` into `claims/`. Update routes and tools to call those functions, and have the PostgreSQL repository import the result types from the claims module. Preserve the synchronous SQLite and asynchronous PostgreSQL call signatures. If a script still imports from the old path, keep a temporary re-export until that caller moves.

**Acceptance criteria.** Two cleaners racing for the same property receive one HTTP 201 and one HTTP 409, with exactly one `pick:claimed` event. A cleaner can only release their own claim. On PostgreSQL, consuming a confirmed proposal and writing its claim share one transaction, and the broadcast follows the commit. [Real-time contract tests](../../spec/realtime.test.ts) · [Transaction tests](../../integration/postgres/migration.test.ts)

### PR 2 · Move shared operations into their owning modules

Move property listing and label queries to `properties/`, cleaner status and leaderboard queries to `cleaners/`, and `applyReviewBatch`, `getReviewsSummary`, and `ReviewBatchItem` to `reviews/`. Keep pure calculations in `ranking/`. Update callers in the evaluation runners, backup restore script, and import rehearsal.

**Acceptance criteria.** Assistant tools and the database repository have no imports from `api/admin.ts` or `api/cleaner.ts`. Given the same fixture, HTTP responses and tool results agree on business values such as available slots and claim ownership. The SQLite restore script can still read restored data.

### PR 3 · Separate prompts, orchestration, and assistant tools

Keep `runAssistant` as the entry point. Extract prompt assembly first, preserving the text and its order, then extract the legacy loop. Group tool handlers by reads, proposals, and confirmations. Both orchestration modes should use the same dispatcher and citation checks. Give `searchManuals` a context type for the database handle (`db`), authenticated user ID (`userId`), and optional telemetry. The source endpoint and tool can then share retrieval without making RAG depend on an assistant-owned type. Keep document access checks in the database query. [Current retrieval implementation](../../src/rag/search.ts)

**Acceptance criteria.** Tool names, ordering, schemas, and permissions match the baseline for each role. Confirmation consumes only the proposal version read at request start. Web responses include source metadata from the current turn, Slack replies carry plain-text citations, and each completed request records usage once. Both orchestration modes pass the evaluations below.

### PR 4 · Separate app construction from startup

Make `app.ts` accept the database and telemetry as arguments. Keep database selection, telemetry configuration, and shared initialization in the entry point. Have tests and the local RAG script import `buildApp` from `app.ts`. Preserve Fastify detection in the Vercel entry point and check the Preview packager, which replaces `src/server.ts` when assembling its bundle. [Preview packager](../../scripts/stage3-preview/prepare.ts)

**Acceptance criteria.** A test can import `buildApp` and supply its own database without opening a port or creating a global connection. Concurrent first requests share one initialization. Verify local startup with `pnpm start`, then exercise the default Vercel handler, login, static assets, and README page in the compiled runtime tests. [Compiled runtime tests](../../scripts/compiled-runtime.test.ts)

## Verification before and after each change

1. **Record a baseline at the starting commit.** Run `pnpm typecheck` once. Run `pnpm test:unit` and `pnpm check:postgres` with `ASSISTANT_ORCHESTRATION=legacy`, then repeat both with `ASSISTANT_ORCHESTRATION=langgraph`. The PostgreSQL check requires Docker and runs the HTTP contracts against its own test app. Repeat the relevant checks on each PR. [CI workflow](../../.github/workflows/preview-checks.yml)
2. **Compare assistant behavior.** Run `pnpm eval:stage2` for SQLite replay and `pnpm eval:stage3` for both modes on PostgreSQL. The Stage 3 targets per mode are 7/7 database, 14/14 claims, 4/4 manual, and 11/11 refusal cases, with matching replies and expected database state. These scores measure application contracts using scripted model responses. [Stage 2 evaluation](../../evals/stage2/README.md) · [Stage 3 evaluation](../../evals/stage3/README.md)
3. **Update evaluation input paths when files move.** The Stage 1 and Stage 2 runners list some source paths explicitly. In the PR that moves an implementation, update the files hashed by the runner so the next report identifies the code it exercised. Write a new report for each run to preserve historical comparisons. [Stage 1 runner](../../evals/stage1/run_live.ts) · [Stage 2 runner](../../evals/stage2/run_comparison.ts)

## Existing boundaries worth keeping

Keep unit tests beside their implementations, running-app contracts in `spec/`, and PostgreSQL transaction tests in `integration/postgres/`. Each location tells a maintainer what must be running to exercise a change. Keep `knowledge/cleaner-sops/` for the material the assistant indexes and `docs/` for engineering decisions and operator guides. The first PR delivers value when a reviewer can follow a claim rule in one module and verify its behavior through both HTTP and the assistant.
