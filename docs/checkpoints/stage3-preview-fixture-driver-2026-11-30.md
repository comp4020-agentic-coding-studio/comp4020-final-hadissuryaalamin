# Stage 3 checkpoint: synthetic Preview fixture and model driver

Date: 30 November 2026 (Australia/Sydney).

## Result and scope

The isolated Preview database is seeded and a separate source package is
prepared. Both orchestration modes passed a local HTTP rehearsal of the
compiled package against that database. This does not establish a successful
Vercel build or execution. No commit, push, merge, deployment, Production
change, real Slack send, paid model call or external telemetry export occurred.

The normal `src/` application, frozen golden cases/rubric, prior reports,
versioned migrations and default Vercel packaging remain unchanged. New
operator code lives in [scripts/stage3-preview](../../scripts/stage3-preview/README.md).

## Synthetic data

The owner-approved target is `pkfgxqnjozfjkfzsflpo`, Free/Sydney. Seed generation
used the existing SQLite evaluation fixture, new bcrypt password hashes and
the repository's six visibly fictional SOP drafts. The existing pinned CPU
E5 model produced 31 real embeddings; no answer-provider call was made.

| Table | Persistent fixture rows |
| --- | --- |
| users | 4, with new private demo passwords |
| cleaners | 3 |
| reviews | 18 |
| properties | 4 |
| picks | 2 |
| doc_chunks | 31, all general and fictional |
| assistant_usage / pending_proposals / slack_jobs | 0 after rehearsal cleanup |

The reviewed seed ran once through the project-scoped Supabase tool, in one
transaction. It locks the nine application tables, requires the Preview-only
runtime role and empty tables, inserts only generated synthetic data and
advances identity sequences beyond the explicit fixture IDs. It neither
imports a Production snapshot nor weakens runtime document-write permissions.
Security and health advisors returned no findings after seeding.

The private seed receipt records SQL SHA-256
`38cee2ccb0d2b69076381a737c54fff965c981d7fcb33e1840114d0ba6faa146`.
SQL, plaintext demo logins and fresh application secrets remain only under
ignored `data/stage3-preview/seed-4bfb6b6e-3798-4acb-9098-24ba48a859c9/`.
Do not copy this directory into the deployable source or Git.

## Preview-only runtime

The prepared package has 72 source/configuration/assets files. Its generated
`src/server.ts` loads the original server, preserved byte-for-byte as
`src/application.ts`, after validating Preview mode, exact target role/project,
scripted model/token and Slack stub configuration. It starts the model server
only on loopback and replaces the configured model URL with that listener.
Production, owner/foreign database logins, real provider credentials, external
model URLs, owner ingestion connections and real Slack sending are rejected.

The assistant's test shortcut remains disabled. Requests therefore execute
the real Anthropic SDK, Legacy/LangGraph loop, tools, database, citation
finalization and usage writes. Model choices and response text are scripted.
Only the six documented exact messages are supported. There is no external
provider fallback or publicly callable fixture/model control endpoint.

The model is stateless across requests: each response derives from that
request's own messages, advertised tools and matching tool-result IDs.
Concurrent conversations do not mutate a shared replay plan. SOP answers
select the citation ID from actual permitted retrieval, never a guessed ID.

Package assembly uses an explicit source allowlist and checks known private
values. Private data, env files, seed SQL, logs, model caches and tests are
excluded. All automatic Git deployments are disabled in the generated config;
the repository's existing config is unchanged. The package manifest records
source/file hashes and the dirty working-tree state, not a fictitious new commit.

Compilation testing caught a TypeScript dynamic-import extension issue in the
generated loader. The final loader uses a function declaration that emits a
`.js` import. A regression check actually loads the emitted module with a
test application, and the full rehearsal exercises the real compiled app.

## Validation

| Check | Result |
| --- | --- |
| TypeScript | Passed |
| Full unit/compiled-runtime suite, each selector | 493/493 in 58 files |
| New Preview guard/protocol/SDK/loader tests, included above | 16/16; real SDK/tool traces tested on both selectors |
| Compiled local HTTP rehearsal, Legacy | 12/12, six usage rows |
| Compiled local HTTP rehearsal, LangGraph | 12/12, six usage rows |
| Fixture cleanup after each selector | Restored two initial picks and zero proposal/job/usage rows |
| Hosted database security/health advisors | No findings |

Per selector, the HTTP checks cover assets, unauthenticated rejection, real
Cleaner login, Admin-role rejection, input validation, database status,
proposal without a claim, separate confirmation with one claim, a sourced SOP,
unsupported job-status refusal and a signed synthetic Slack event. The real
durable worker completes the event using its no-op sender. Local traces in
the new SDK tests use an in-memory exporter only.

The selected package is
`data/stage3-preview/packages/65a209c7-f668-4a05-9a2c-3add8ce9ec44/`, with its
adjacent JSON manifest. Successful rehearsal evidence is
`data/stage3-preview/rehearsal-febc5dfc-1aea-4a6a-9420-1fb1ece38530/report.json`.
`data/stage3-preview/session.json` records these selections and private env/login
paths for the next operator. Earlier failed package/rehearsal receipts remain
preserved; they are not the selected result. Both rehearsal processes stopped.

The GitHub CI success for `248c17d` predates this new tooling. These checks ran
locally using Node 24.21.0 and installed locked dependencies. Neither new GitHub
CI execution nor a fresh Vercel installation is claimed.

## Next boundary

The private env has telemetry disabled and no Langfuse keys. Before a hosted
Preview, review its exact source manifest and branch-scoped environment,
synthetic trace identification, Tokyo export/key-transfer scope and protected
deployment access. Preserve the retired Preview access on Production.

Actual Vercel background flush/termination behavior, Cloud ingestion from that
runtime and failed-delivery recovery remain unverified. The no-op Slack stub
cannot prove a failed send/retry; local recovery evidence remains separate.
No complete Stage 3 rollout or live-model quality claim is made. Historical
live evaluation results remain unchanged.
