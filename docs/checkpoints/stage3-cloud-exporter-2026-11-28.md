# Stage 3 checkpoint: Tokyo Cloud exporter preparation

Date: 28 November 2026 (Australia/Sydney).

The owner selected Langfuse Cloud Hobby and the Tokyo region. The project has
not yet been created. This checkpoint adds the local exporter, startup wiring,
private configuration template and synthetic smoke command. Actual Cloud
ingestion and a UI screenshot remain pending credentials.

## Repository and scope

`main` HEAD remains `7424519dd0dcabab4d6fbf4a0eace477783ebab7`; a direct
`git ls-remote origin refs/heads/main` matched it before edits. Existing Stage 3
changes were preserved. No commit, push, deployment, Production configuration
change, hosted database operation or real Slack send occurred.

The hosting/dependency decision was added to [ADR 0011](../decisions/0011-langfuse-tracing.md)
before implementation. The runtime uses the official OTLP HTTP/JSON exporter
0.223.0, paired with the existing trace SDK 2.12.0 and an explicit resources
2.12.0 dependency. The SDK moved from dev dependencies to runtime dependencies.
Newer exporter versions require a different OpenTelemetry/API major pairing;
the existing pins were retained. No package-age or build policy was relaxed.

## Changes and flow

`src/assistant/cloud-telemetry.ts` constructs an isolated batch provider only
with the explicit flag, exact Tokyo base URL and both valid-format keys. It
refuses inherited OTLP exporter settings to prevent merging unrelated auth/TLS
configuration. Static resource attributes exclude host/process/environment
metadata. Existing allowlisted Langfuse observations supply the payload.

The server singleton injects this provider into existing web/Slack telemetry
paths. Invalid or absent configuration leaves tracing disabled. Existing
bounded flush/shutdown and failure-isolation behavior remains in place.

`pnpm trace:stage3` loads ignored local project keys and executes real
proposal/confirmation tools through a loopback scripted model, once per
selector, with fresh synthetic in-memory databases. It strictly flushes the
exporter, writes a unique private receipt and closes resources. Transport
acceptance and UI verification are separate receipt fields. No paid model or
Production credential is used. See [local setup](../guides/local-langfuse.md).

## Local verification

- TypeScript passed.
- Frozen-lockfile offline dependency installation passed after moving the SDK
  to runtime dependencies and refreshing the lockfile.
- 459 unit tests in 55 files passed per orchestration selector.
- Eleven new tests exercise the actual OTLP serializer and HTTP exporter,
  redirected to loopback with synthetic keys. They cover opt-in/region/key
  validation, inherited-header rejection, static resources, safe payloads,
  nested span identity, failure isolation and the real synthetic claim smoke
  with both successful and rejected transport responses.
- 19 running-server SQLite HTTP/WebSocket contracts passed per selector;
  both disposable apps stopped.
- Stage 3 real PostgreSQL/CPU evaluation passed database 7/7, claims 14/14,
  manual 4/4 and refusal controls 11/11 per selector, with 36/36 exact replies.
  Total evaluated messages: 72. The container was removed afterward.
- Frozen golden set/rubric/fixtures and Stage 1/2 reports remain unchanged;
  the local credential template is confirmed ignored by Git.

Ignored evidence:

- Unit, loopback transport, HTTP and lock verification logs:
  `data/stage3-cloud/`.
- Current scripted category evaluation:
  `data/evals/stage3/evaluation-87a03815-eacd-4938-94ce-0e4ed04df21c.json`.
- Empty-key local configuration template:
  `data/stage3-cloud/langfuse.env` (not an evaluation artifact; keep private).

## Remaining acceptance

All exporter tests contacted loopback only. No Cloud request or telemetry
export was made during this checkpoint. The user must create the Tokyo Hobby
project and place its keys in the private local file. Then run the synthetic
smoke, inspect both trace trees in Langfuse and save an appropriate screenshot.
No hosted ingestion, UI rendering, durable delivery or Vercel lifecycle claim
is established yet. Invalid startup configuration currently disables telemetry
silently; the explicit smoke command reports failure with a generic receipt.

Scripted contracts remain separate from live model quality. The Stage 1 live
result is still 9 pass, 1 partial, 2 fail. No paid re-evaluation or GitHub CI run
was performed. Stage 3 remains incomplete until hosted acceptance is recorded.
