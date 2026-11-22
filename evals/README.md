# Assistant baseline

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
enabled app stub cause a clear failure before the run. No live score has been
recorded yet.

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

The current result is saved under ignored `data/evals/postgres-replay.json` and
includes `database: "postgresql"`. SQLite replay remains available with `pnpm eval`.
These remain scripted protocol checks; live model quality is still unmeasured.
