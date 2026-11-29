# Assistant baseline

Stage 3 adds a separate [versioned category evaluation](stage3/README.md) for
database, claims, manual/SOP and refusal controls. Run `pnpm eval:stage3` for
free scripted checks against disposable local PostgreSQL and CPU retrieval;
this preserves the frozen baseline below.

Stage 1 document retrieval and answer-contract cases live separately in
[`evals/stage1/`](stage1/README.md). Run `pnpm check:postgres` for actual CPU
embedding/pgvector retrieval and `pnpm test:unit` for answer/source contracts.
Those contract/retrieval checks do not measure live answer quality. The separately
approved [Stage 1 live review](stage1/live-review-2026-11-25.md) records the
25 November run and its limits. None of these changes this frozen baseline.

The golden set has **28 messages in 22 scenarios**: database answers, property
claims, unsupported manual/job questions, and authorization. It uses synthetic
Admin/Alice/Bob/Carol accounts and four example units in a new in-memory
database for every scenario. It never imports `src/db/index.ts` or opens the
application database. Messages enter the same `runAssistant` function used
by web chat and signed Slack events, with `via: "slack"`. Slack transport is
covered separately by the existing unit and running-server contracts.

## Replay without API costs

```sh
pnpm eval
pnpm eval --case confirm-claim
```

Replay starts a loopback HTTP server that speaks the Anthropic Messages
protocol. Scripted responses choose the tools; the real SDK, assistant loop,
role-scoped dispatcher, proposal store, usage tracking, and business functions
execute normally. Replies echo the real tool results. This is independent of
the app's constant `ASSISTANT_TEST_STUB` response.

Each turn checks reply patterns, exact property ownership and slots, every
user's pending proposal, and unchanged accounts/ranks/reviews/properties.
Regressions fail the command. The race scenario inserts Bob's successful
claim between Alice's proposal and confirmation; the running-server suite
separately covers simultaneous HTTP claims.

Replay does **not** measure model accuracy, inference latency, or token use.
Unsupported replies are scripted, so they do not demonstrate a model's refusal
behavior. Replay token totals are `null`. Its timings measure local execution
only. The recorded [v1 replay](baselines/v1-replay.json) is a contract baseline,
not the live v1 eval required before a model comparison.

## Live model evaluation

Configure the owner's `ANTHROPIC_AUTH_TOKEN` privately. Optional
`ANTHROPIC_BASE_URL` and `ANTHROPIC_MODEL` follow the existing app settings;
the runner does not print credentials. Unset `ASSISTANT_TEST_STUB`.

```sh
# Start with one case to verify the model/account configuration.
pnpm eval --mode live --case alice-status
pnpm eval --mode live --output data/evals/v1-live.json
```

These calls use the configured API and incur its normal usage charges. Live
mode uses the actual model's tool choices and replies, sums recorded input
and output tokens, and records per-turn latency. Missing credentials or an
enabled app stub cause a clear failure before the run. The [23 November live comparison](../docs/baselines/live-comparison-2026-11-23.md)
recorded 26/28 for original v1 and 25/28 for migrated PostgreSQL. See its manual
review for false negatives and a genuine grounding issue; these are rubric pass
rates, not independently judged accuracy figures.

The reply rubric uses simple case-insensitive regular expressions, not an LLM
judge. Inspect answers and failed patterns manually: wording can fail a correct
answer, and a matching phrase alone does not prove a complete answer. Exact
database and proposal checks apply in both modes. Keep model settings and the
fixture/golden-set versions constant when comparing runs. Reports include the
source commit, whether runtime source matches `v1.0`, and a golden-set digest.
Do not overwrite the saved v1 baseline when evaluating a later implementation.

## Existing application checks

`pnpm check` still requires a running, isolated server, as described in
`spec/README.md`. Both processes need the same test admin and Slack settings.
On Windows, call `pnpm.cmd` if PowerShell blocks the `pnpm.ps1` wrapper.

In the server terminal (PowerShell):

```powershell
$env:DB_PATH = 'data/v2-checks/app.db'
$env:PORT = '18080'
$env:SEED_ADMIN_USERNAME = 'fixture-admin'
$env:SEED_ADMIN_PASSWORD = 'fixture-only-password-1'
$env:SESSION_SECRET = 'local-test-fixture-session'
$env:ASSISTANT_TEST_STUB = '1'
$env:SLACK_TEST_STUB = '1'
$env:SLACK_SIGNING_SECRET = 'local-test-fixture-slack'
$env:SLACK_CHANNEL_ID = 'CFIXTURE01'
pnpm.cmd start
```

In the check terminal:

```powershell
$env:APP_URL = 'http://127.0.0.1:18080'
$env:SEED_ADMIN_USERNAME = 'fixture-admin'
$env:SEED_ADMIN_PASSWORD = 'fixture-only-password-1'
$env:ASSISTANT_TEST_STUB = '1'
$env:SLACK_SIGNING_SECRET = 'local-test-fixture-slack'
$env:SLACK_CHANNEL_ID = 'CFIXTURE01'
pnpm.cmd check
pnpm.cmd eval
```

These are disposable local test settings. Use a fresh test database or matching
existing fixture credentials; the seed does not reset an existing account.

## PostgreSQL parity

`pnpm check:postgres` runs the same 28 messages against real PostgreSQL after
importing synthetic fixtures into an isolated database. It verifies exact picks,
proposal ownership, protected rows, and usage completion, then runs the existing
HTTP/WebSocket contracts against the PostgreSQL app. Docker Desktop is required;
the temporary database uses tmpfs and is removed afterward.

Each result is saved under ignored `data/evals/postgres-replay-<implementation>-<uuid>.json`
and includes `database: "postgresql"` and the orchestration selector. SQLite replay remains available with `pnpm eval`.
These remain scripted protocol checks. Live-model results are recorded separately
in the comparison linked above.

## Compare the original and migrated runtime

For the Stage 1 loop versus LangGraph, use the separate free
[Stage 2 comparison](stage2/README.md). The historical comparison below remains
the original v1 SQLite versus migrated PostgreSQL measurement.

The comparison runner extracts the historical baseline harness from commit
`8bd9c2866b1c375d3ac318516e406996e292dbbe`, verifies every file against Git,
and verifies that its `src/` and `public/` match `v1.0`. Both variants must
use the frozen 22-scenario, 28-message golden set. It never changes the tag.

```powershell
# Free, Docker-free preparation: both runtime versions against isolated SQLite.
node scripts/compare-baselines.ts --self-check
node scripts/compare-baselines.ts --mode prepare

# Free full parity check: original SQLite versus migrated PostgreSQL.
# Start Docker Desktop first. The database is disposable, loopback-only tmpfs.
node scripts/compare-baselines.ts --mode replay
```

Only after the owner approves the new paid scope and estimated budget:

```powershell
node scripts/compare-baselines.ts --mode live --approve-paid --budget-usd 2
```

Live mode runs **56 messages total**, once per variant, using `claude-sonnet-5`
and the personal Anthropic token from ignored
`data/production-setup/providers.env`. It clears inherited database, Slack,
Anthropic gateway, and test settings. It imports only synthetic fixtures into
a newly created local PostgreSQL server; it does not connect to hosted data or
send Slack messages. The migrated variant uses a restricted backend role.

The runner checkpoints each scenario in a new ignored `data/evals/comparison-*`
directory. `comparison.json` includes category scores, replies, state-check
failures, tokens, latency, source provenance, and completion status. Preserve
partial runs and review them before authorizing any retry. A missing usage
record, execution failure, or unexpected protected-row mutation stops the run.
Ordinary rubric and claim/proposal failures remain recorded evaluation results.

Cost estimates use Sonnet 5 standard pricing: US$2/million input tokens and
US$10/million output tokens ([provider pricing](https://platform.claude.com/docs/en/about-claude/pricing)).
The runner checks the remaining estimated budget **between scenarios**, with
a US$0.50 reserve. This is not a provider-enforced billing cap: a scenario can
finish above the reserve, and failed requests may have unrecorded charges.
Check the provider's usage dashboard for the final charge. No automatic paid
retry is launched by this comparison runner; the original SDK retains its
historical retry behavior inside each request.

`prepare` is not PostgreSQL parity or model-quality evidence. `replay` is not
model-quality evidence. Live results require manual answer review because the
frozen wording rubric can reject a correct paraphrase or accept an incomplete
answer. Do not tune the frozen rubric to raise the score.
