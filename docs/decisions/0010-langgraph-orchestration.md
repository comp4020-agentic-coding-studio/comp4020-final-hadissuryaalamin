# 0010: Request-scoped LangGraph orchestration in TypeScript

**Status:** accepted for incremental local implementation; assistant integration pending
**Date:** 25 November 2026

## Context

Stage 1 uses a manual Anthropic Messages API loop shared by web chat, Slack and
evaluation callers. Stage 2 should make that control flow explicit without
replacing the existing business tools, retrieval, authorization or durable
proposal storage. The owner requested one learning checkpoint at a time.

## Decision

Use the LangGraph Graph API in the existing Node 24 / TypeScript / Fastify app.
Pin these direct runtime dependencies, checked against the official npm registry
before installation:

| Package | Version | Compatibility |
|---|---|---|
| `@langchain/langgraph` | `1.7.5` | Node >=18; peers Core ^1.3.4 and Zod ^3.25.32 or ^4.2.0 |
| `@langchain/core` | `1.5.0` | Node >=20; satisfies LangGraph's peer range |
| `zod` | `4.6.7` | Satisfies both packages; already present transitively in Stage 1 |

Keep pnpm 11.9.0, the existing package manager. It requires Node >=22.13,
which the local Node 24.14.1 satisfies. Record the resolved dependency tree in
`pnpm-lock.yaml`. Compatibility includes installation, TypeScript and native
Node ESM execution checks; declared version ranges alone are not runtime proof.

Core 1.5.1 was the registry's latest release, but pnpm automatically added a
release-age policy exception when installing that exact version. Select Core
1.5.0 (published 20 November) instead and remove the generated exception. Do not
relax package policy for this migration. No install scripts are needed for the
new graph dependencies; retain the existing native-build allowlist.

Keep `@anthropic-ai/sdk` and its native Messages/tool-result types. Graph nodes
can call ordinary async functions, so no `langchain` package, provider adapter,
prebuilt agent or replacement tool schema is needed. Use `StateSchema` with Zod
for explicit typed state. Do not enable tracing services; Langfuse is Stage 3.
LangSmith and checkpoint packages may arrive as transitive dependencies, but
their presence does not enable tracing or persistent graph memory.

The planned graph has three nodes: `call_model`, `run_tools`, and `finalize`.
Conditional edges choose tools or finalization after a model response, and
another model call or finalization after tools. Track the six-call model limit
explicitly: graph steps also include tool/finalization nodes. Preserve tool
execution on the sixth model response before applying the existing fallback.

State is temporary for one user message: native SDK messages, current tool
calls, last model text, model-call count, current-request manual evidence,
token totals and final reply. Keep trusted backend identity, database handles,
attachments, source callback and the proposal ID captured at request start out
of model-controlled state. Retrieve proposals from the existing store on every
request. History, documents and graph state confer neither authorization nor
confirmation. Do not add a checkpointer, persistent graph memory, interrupts,
or a second approval mechanism.

Reuse `runTool`, `searchManuals`, `finishManualAnswer`, proposal transactions and
business operations. Preserve `runAssistant(message, ctx, history?, onSources?)`.
Web retains separate validated source metadata and the existing disclosure;
plain-text Slack callers retain compact citations and fictional labels.
Preserve 1024 maximum output tokens per model request, the 20-second SDK timeout,
zero SDK retries and one usage record for the model loop, including accumulated
usage on failure. Do not introduce graph retries, tool-result caching or changes
to Slack queue retries. The 20-second SDK timeout is not a whole-request timeout.

Keep the Stage 1 loop selectable through a feature flag, defaulting to the old
implementation until comparison evidence supports changing it. Select the
implementation before executing the request. Do not automatically replay a
failed graph request through the old loop: an action may already have committed.

## Checkpoints and evidence

The dependency checkpoint installs the pinned dependencies and adds a small offline
compatibility test. It does not connect a graph to `runAssistant` or introduce
the feature flag. Subsequent checkpoints implement the state/nodes and selection
incrementally, then compare both implementations using identical scripted model
responses and fresh isolated synthetic fixtures. Keep the frozen v1 rubric and
all previous reports intact. Scripted tests establish protocol/state contracts,
not live model accuracy, latency or token efficiency.

Existing confirmation code binds execution to the proposal version captured at
request start. Its interpretation of a clear yes in the latest message is
currently prompt-directed; it is not a deterministic semantic confirmation
validator. Preserve that distinction and test history/document confusion during
the migration rather than claiming LangGraph itself enforces consent.

No new paid model evaluation, Production access, deployment, hosted migration,
Preview access restoration or Fly machine restart is part of this decision.
Any paid evaluation needs a new owner-approved scope and budget.

## Dependency checkpoint verification

Verified locally after selecting Core 1.5.0:

- Installation and an offline `--frozen-lockfile --ignore-scripts` reinstall pass
  with pnpm 11.9.0 and the ignored workspace-local package store.
- TypeScript passes with `node node_modules/typescript/bin/tsc --noEmit`.
- All 342 unit tests pass, including two new compatibility tests preserving
  native Anthropic tool-result messages, fresh state on separate invocations,
  and a single attempt when a scripted model node throws.
- A graph invocation passes under native Node 24 ESM outside Vitest.
- All 19 existing HTTP/WebSocket contracts pass against a fresh in-memory SQLite
  app with synthetic credentials and assistant/Slack stubs. The app is stopped
  afterward. Hosted database/provider settings are cleared for that run.
- The existing assistant, API, Slack, RAG and frontend runtime files have no
  changes. The build allowlist and package-age policy have no content changes.

The graph exists only inside compatibility tests at this checkpoint. These
checks do not establish real assistant graph parity, live answer quality,
PostgreSQL integration or hosted deployment compatibility. The 43 PostgreSQL
checks remain prior Stage 1 evidence and were not rerun for this dependency-only
checkpoint. No paid provider call or Slack delivery was made.

## State and model-node checkpoint

Implemented locally on 25 November 2026 in `src/assistant/graph.ts`:

- `AssistantState` contains native SDK messages, model-call count, last nonempty
  model text, current tool calls, and input/output token totals. Defaults are
  fresh for each invocation without a checkpointer. SDK object fields use
  `z.custom` for TypeScript typing; this does not validate external inputs or
  replace the existing API and tool-boundary checks.
- `createCallModelNode` receives the backend's configured Anthropic client,
  system prompt, model and role-scoped tool definitions outside graph state.
  It constructs no client and does not override the caller's timeout/retry
  configuration. Integration must supply the existing 20-second, zero-retry
  client. Each call retains the 1024-token output limit.
- A successful response increments the model-call count, sums available token
  usage, extracts text and tool requests, and appends the complete assistant
  response when a tool-result message must follow. Empty text retains the
  previous text, matching Stage 1. New text-only responses clear old tool calls.
  Updates do not mutate the caller's input messages or counters.
- The node records requested actions only. It does not run tools, retrieve
  documents, stage/confirm proposals, validate final citations or write usage
  rows. SDK failures propagate to the future orchestration wrapper; this node
  is not a user-facing API and does not implement public error translation.

Six scripted graph tests replace the two earlier compatibility-only tests.
They cover prompt/tool/native-message forwarding, wallet SOP search capture,
claim-proposal arguments without execution, token accumulation and missing
usage, text handling, invocation isolation, and failure without automatic retry.
TypeScript, all **346 unit tests**, and all **19 HTTP/WebSocket contracts** pass.
The contracts use fresh in-memory SQLite and synthetic settings with
assistant/Slack stubs, and the test app is stopped afterward. A native Node
TypeScript graph invocation also passes through the real Anthropic SDK against
the existing loopback-only scripted replay server, with no provider call.

Only the test harness compiles `START`, `call_model`, `END` at this checkpoint.
The Stage 1 runtime and its prompt builder remain unchanged. Tool/finalization
nodes, six-call routing, the usage/error wrapper, feature-flag selection and
full old/new comparisons remain future checkpoints. PostgreSQL and hosted
acceptance were not rerun. No paid evaluation, Slack delivery, push, deployment
or Production change was made.

## Tool-node checkpoint

Implemented locally on 25 November 2026:

- `AssistantState.manualSearches` retains raw retrieval results for later
  citation/source validation. `createRunToolsNode` runs existing `runTool`
  calls, appends native Anthropic `tool_result` blocks in request order, and
  clears consumed tool calls. Empty tool lists leave messages unchanged.
- The factory requires the backend's proposal ID captured at request start
  (`string | null`) and copies the trusted context before graph execution.
  Missing IDs fail closed to null at runtime. It never derives identity, role,
  attached file or proposal version from graph messages, evidence or tool input,
  and never refreshes the proposal snapshot between tool rounds. A new user
  message must receive a newly captured context from the future wrapper.
- Calls retain Stage 1's `Promise.all` execution and per-tool error results.
  Results remain ordered even when one call is forbidden or unknown. Existing
  business-tool role/input validation and proposal storage are reused unchanged.
- Search results retain exact source/chunk/fictional metadata in state. The
  model-facing result omits section ordinals and supplies exact citation strings,
  matching Stage 1. Denied, unavailable, invalid and empty searches retain their
  status and empty evidence. The existing query-only tool rejects property
  filters before retrieval. This node does not validate final answers or return
  source-panel metadata; that remains the next checkpoint.

Nine new tool-node tests use a fresh synthetic in-memory SQLite fixture per
case and mock only retrieval. They verify captured caller isolation, role
denial with independent tool results, SOP evidence formatting/accumulation,
denied/empty/unavailable retrieval, property-filter rejection, no-op execution,
same-request proposal refusal, later confirmation with a fresh proposal ID,
and rejection of replacement proposal IDs supplied in model data.

TypeScript, all **355 unit tests**, and all **19 HTTP/WebSocket contracts** pass.
A native Node check also runs the real Anthropic SDK against the loopback
scripted replay server: first model response, real `get_my_status` fixture tool,
second model response. The status remains Alice's, picks remain unchanged and
the model-call count is two. All local replay/HTTP servers are stopped afterward.
No paid provider call or real Slack delivery is made.

These tests verify server-side execution/version guards, not a live model's
interpretation of explicit confirmation or resistance to document instructions.
Real PostgreSQL retrieval/transactions and hosted acceptance were not rerun.
The application still uses Stage 1; finalization, bounded conditional routing,
usage/error integration, feature-flag selection and full old/new comparisons
remain pending. No database schema or existing runtime was changed, and no
push, deployment or Production mutation was made.

## Finalization-node checkpoint

Implemented locally on 25 November 2026:

- `AssistantState.reply` stores validated output separately from raw model text
  and the SDK transcript. `createFinalizeNode` delegates directly to the existing
  `finishManualAnswer(lastText, manualSearches, onSources)` guard.
- The optional source callback stays outside state. Web callers receive concise
  text plus exact, deduplicated cited source metadata; uncited evidence is not
  disclosed. Plain-text callers retain compact citations and fictional labels.
  Source title, chunk ID, fictional status and original excerpt text are retained.
- Finalization does not mutate messages, evidence, raw text or accumulated usage.
  It makes no model/tool calls and does not write business data. Historical
  citations cannot replace current-request retrieval. Existing normalization and
  refusal behavior remain unchanged, including whitespace handling.

Eleven new graph tests cover web metadata/citation deduplication, Slack format,
missing/unknown/wrong-source/mixed-group citations, denied/empty/unavailable
retrieval, historical citations, and a fresh business reply after a SOP request.
TypeScript, all **366 unit tests**, and all **19 HTTP/WebSocket contracts** pass.
A native Node graph runs model, real fixture tool, second model and finalization
against the loopback scripted Anthropic protocol. Both a normal account-status
reply and SQLite's retrieval-unavailable refusal pass with unchanged picks and
no source disclosure. Local replay and fixture HTTP servers are stopped afterward.

The application still uses Stage 1. Only test harnesses connect the nodes at
this point. Bounded conditional routing, round-limit fallback, the usage/error
wrapper, local debug-trace integration, feature-flag selection and full old/new
comparisons remain pending. The final node consumes `lastText` as provided;
the later routing/wrapper checkpoint must preserve Stage 1's round-limit fallback.
These tests establish source contracts, not live semantic answer accuracy.
PostgreSQL and hosted acceptance were not rerun. No paid model call, real Slack
delivery, push, deployment or Production change was made.

## Bounded routing checkpoint

Implemented locally on 26 November 2026:

- `createAssistantGraph` now compiles the three existing nodes with conditional
  edges. A model response with tool calls routes to `run_tools`; a response
  without them routes to `finalize`. After tools, fewer than six successful
  model responses routes back to the model; otherwise the graph finalizes.
- The sixth response's requested tools still execute. The budget counts model
  requests, not tools in a response or graph node executions. Six tool rounds
  and finalization require thirteen node executions, so a six-step graph
  recursion limit would terminate too early. The compiled graph uses the
  installed runtime's default step limit, verified by the six-round tests.
- `roundLimitReached` is set only after tools exhaust the model-call budget.
  Finalization then uses the last nonempty model text, or the existing timeout
  wording when no text exists. A text-only response, including an empty sixth
  response, keeps Stage 1's normal completion behavior. Raw `lastText` remains
  unchanged and all fallback text still passes through the source guard.
- The existing six-call, 1024-output-token and fallback-text constants now live
  in `src/assistant/limits.ts`, shared with the legacy loop. Its only runtime
  edit is importing those unchanged values. The graph is still not selected
  by web/Slack and has no new retries, checkpointer or approval mechanism.

Eleven new routing tests cover direct completion, wallet retrieval and source
callbacks, multiple tools in one model response, individual tool refusals,
six-round termination, sixth-round proposal staging, source checks on exhaustion,
same-message proposal refusal across graph cycles, and stopping on model errors.
Four termination cases run identical scripted responses against the legacy loop
and the graph with separate, identically seeded synthetic fixtures. Replies,
request counts and property state agree, including the empty sixth-response
edge case. This is limited control-flow parity, not a full implementation/model
comparison: prompt assembly, usage persistence and public error handling are not
yet shared through a graph wrapper.

TypeScript, all **377 unit tests**, and all **19 HTTP/WebSocket contracts** pass.
Native Node/real SDK loopback replay passes for direct text, account status and
SQLite retrieval-unavailable refusal using the actual conditional graph. The
fixture servers are stopped afterward. PostgreSQL and hosted checks were not
rerun; no paid model request or real Slack delivery was made. The frozen v1
rubric and saved evaluation reports remain unchanged.

Next checkpoints must add usage/error/local-debug handling around graph execution,
select the implementation through a flag defaulting to Stage 1, and perform full
old/new comparisons. In particular, accumulated successful-call usage must be
recorded once even when a later model node fails. The graph currently propagates
errors to its caller and does not write usage rows. No push, deployment or
Production mutation was made in this implementation checkpoint.

## References

Checked on 25 November 2026:

- [Official TypeScript Graph API](https://docs.langchain.com/oss/javascript/langgraph/graph-api)
- [Official Graph API build checklist](https://docs.langchain.com/oss/javascript/langgraph/use-graph-api)
- [LangGraph 1.7.5 registry metadata](https://registry.npmjs.org/@langchain/langgraph/1.7.5)
- [Core 1.5.0 registry metadata](https://registry.npmjs.org/@langchain/core/1.5.0)
- [Zod 4.6.7 registry metadata](https://registry.npmjs.org/zod/4.6.7)
