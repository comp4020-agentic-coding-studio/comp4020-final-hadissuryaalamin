# Local Stage 3 traces in Langfuse Cloud Hobby

The selected destination is Langfuse Cloud Hobby, Tokyo:
`https://jp.cloud.langfuse.com`. This checkpoint prepares a local synthetic
smoke run. It does not deploy StayCrew or change Production settings.

## Project and private configuration

1. Sign up at [Langfuse Tokyo](https://jp.cloud.langfuse.com) and create a
   project such as **StayCrewV2 Stage 3** on the free Hobby plan.
2. Create project API keys in the project's settings. Keep the secret key
   private; do not paste it into chat, source files or shell arguments.
3. Fill the prepared local file `data/stage3-cloud/langfuse.env`:

   ```dotenv
   ASSISTANT_TELEMETRY=1
   LANGFUSE_BASE_URL=https://jp.cloud.langfuse.com
   LANGFUSE_PUBLIC_KEY=
   LANGFUSE_SECRET_KEY=
   ```

   Put the actual project keys after the last two equals signs. The entire
   `data/` directory is ignored by Git. Do not commit this file. Ordinary app
   startup does not automatically load it; the smoke command explicitly does.

Use the pinned Node 24/pnpm environment and installed dependencies. Run from
the repository root:

```sh
pnpm trace:stage3
```

This command loads only the indicated local env file. Inherited environment
values take precedence over Node's env file, so remove conflicting shell
settings first. The exporter refuses any nonempty `OTEL_EXPORTER_OTLP*`
configuration: the official exporter otherwise merges inherited headers and
TLS options, which could forward credentials belonging to another service.

## What the smoke command does

The command creates fresh in-memory SQLite business fixtures, starts a
loopback Anthropic-compatible server and runs the frozen property-claim
proposal/confirmation scenario once per selector. The model tool choices and
responses are scripted. Real assistant loops, authorization, proposal storage,
claim execution, citation finalization and usage writes still run. It checks
the final owner, cleared proposal and two usage records in each fixture.

Since 30 November, this also uses the actual durable Slack worker with an
injected fake sender. Proposal delivery succeeds, the first confirmation
delivery deliberately throws, and a due retry sends the stored reply. Only the
disposable fixture's retry timestamp is advanced. Assertions require two
assistant executions, three send attempts, identical confirmation/retry replies
and no extra usage or claim. No real Slack request is made.

Inherited application database and paid model settings are replaced during
execution and restored afterward. It never opens the application singleton
database, calls a paid model or sends a real Slack message. Docker is not
needed for this small transport demonstration. The separate
`pnpm eval:stage3` command still covers PostgreSQL and CPU SOP retrieval with
telemetry disabled.

The expected Cloud view contains two synthetic evaluation traces, one per
selector. Each now contains 17 observations, including proposal/confirmation
requests, model/tool/finalization steps, three worker attempts and three delivery
attempts. Find recent observations using the start
timestamp printed by the command and metadata `synthetic: true` on the outer
request. Nested assistant requests retain their ordinary channel/role/mode
metadata. No actual conversation text is needed to inspect nesting or timing.

## Reading the new trace

Open a **new** execution. Historical traces are unchanged; the original
28 November screenshot still shows generic node names and no Preview outputs.

The new outer node is **Demo assertions passed**. Its Preview Output is a
generated summary:

```json
{"outcome":"scenario_verified","scenario":"claim_delivery_retry"}
```

This means all demo assertions passed, including the deliberately failed
delivery and successful retry. The expected sequence is:

```text
Demo assertions passed
  slack.job (proposal, attempt 1)
    assistant.request
      call_model
      Claim proposal: proposal_created
      call_model
      finalize
    Slack reply: delivered
  slack.job (confirmation, attempt 1; expected ERROR)
    assistant.request
      call_model
      Confirm claim: claim_created
      call_model
      finalize
    Slack reply: delivery_failed (expected ERROR)
  slack.job (confirmation, attempt 2; reusedReply: true)
    Slack reply: delivered
```

Click **Confirm claim: claim_created**, then Preview. Output must contain
`{"outcome":"claim_created"}`. The failed and successful delivery nodes contain
`delivery_failed` and `delivered` outputs respectively. The retry job's Metadata
shows `attempt: 2` and `reusedReply: true`; it has no new assistant/model/tool
children. The proposal reply was also delivered, so each complete demo has
two `delivered` nodes and one `delivery_failed` node.

Input remains undefined because no input capture is enabled. Model output
also remains undefined; only generated outcome summaries are exported. This
does not indicate an error. For other node details, inspect Metadata.

| Outcome | Meaning |
| --- | --- |
| `proposal_created` | A pending claim proposal was stored; no claim yet |
| `claim_created` | The claim function succeeded and its transaction completed |
| `already_claimed` | Existing ownership prevented the claim |
| `no_free_slot` | Cleaner capacity prevented the claim |
| `property_not_found` / `cleaner_profile_missing` | Required business row was absent |
| `invalid_input` / `forbidden` | Existing validation/role check refused the action |
| `no_pending_proposal` | The captured proposal version was unavailable, expired or disallowed |
| `action_not_supported` | Stored proposal type was unsupported |
| `delivery_failed` | The send operation rejected/threw |
| `delivered` | The send operation returned successfully |

In the live worker, `delivered` means Slack's API accepted the reply; it does
not prove a human read it. On a network timeout, `delivery_failed` describes a
failed acknowledgement and cannot prove Slack never received the message. In
this demo, both statuses refer to the fake sender. Read-only tools, release and
admin-success branches have not acquired claim outcomes; an absent outcome must
not be interpreted as business success. `status: completed` still only means
the tool returned normally.

## Temporary full synthetic Preview mode

At the owner's request, the fixed synthetic demo can show logical input/output
for learning. Use:

```sh
pnpm trace:stage3 --show-demo-io
```

The new receipt records `debugIO: true`, and the outer trace's Metadata also
shows that flag. Open that new trace; older traces are not rewritten.

| Node | Input | Output |
| --- | --- | --- |
| Demo wrapper | Fixture, scenario and two user messages | Final fixture state, checks, three replies and reuse counts |
| `assistant.request` | Message and supplied history | Final reply |
| `call_model` | Actual system prompt, tools, model settings and message list | Scripted SDK response content and usage |
| Claim tool | Tool name and actual arguments | Outcome summary and actual return value |
| `finalize` | Generated text and retrieved evidence used by the guard | Final reply |
| `slack.job` | Synthetic Slack message/routing input | Reply, completion/error and retry/reuse information |
| Slack reply | Synthetic recipient/thread and reply text | Accepted result, or fixed send-failure result |

For example, the confirmation tool displays:

```json
{
  "summary": { "outcome": "claim_created" },
  "result": "Claimed Unit 4."
}
```

This is still a scripted synthetic run, not a real Claude conversation or
actual Slack delivery. Every node in the 30 November detailed run was checked
through Observations API v2: 17 input/output pairs per selector. The browser
view of this new detailed run has not yet been visually reviewed.

To return to the metadata/outcome-only policy for future runs:

```sh
pnpm trace:stage3
```

No env file or Production setting is changed by this flag. Capture requires
both the explicit factory capability supplied by the smoke command and a
trusted synthetic root. Descendants inherit that root's capture eligibility;
a child cannot enable it for a non-synthetic root. Application startup uses
neither capability nor a global raw-capture env switch.

Snapshots are cloned at the time of capture, redacting credential-like fields,
known runtime secret values and common credential strings. Passwords, hashes,
cookies, headers, environment objects, graph state, attachments and database
objects are not exported. Each snapshot is bounded to 200,000 serialized
characters; oversized values are visibly marked as truncated. Serialization
failure drops the snapshot without failing or replaying business work. This
mechanism is for the controlled synthetic fixture, not a general-purpose safe
logger for arbitrary live conversations.

Disabling the flag stops future detailed capture. Existing debug traces remain
in Cloud; no deletion was performed. See the
[temporary IO checkpoint](../checkpoints/stage3-synthetic-io-2026-11-30.md).

## Default data and lifecycle boundary

Only the existing allowlisted observation fields are sent: bounded enums,
orchestration/channel/role, operation status, tool names, chunk IDs and numeric
retrieval scores, citation status, retry indicators and generation usage.
New outcomes/scenarios are fixed enums. Preview outputs and Tree labels are
generated solely from those approved values. Arbitrary caller-supplied
input/output fields continue to be dropped.
There are no raw prompts/replies, tool inputs/results, document excerpts,
account identities, cookies, passwords/hashes, credentials or raw exceptions.
The OpenTelemetry resource contains only the static service name `staycrew`.
The two project keys are used in the HTTPS authentication header, not in
observation attributes or receipts.

The exact Tokyo HTTPS base URL, `ASSISTANT_TELEMETRY=1` and both valid-format
project keys are required. Credentials alone do not enable export. Invalid
configuration leaves application telemetry disabled. A separate provider
exports explicit observations only; no global provider, automatic HTTP/DB
instrumentation or resource detection is registered.

The official OTLP HTTP/JSON exporter targets
`/api/public/otel/v1/traces`, with Basic authentication and the documented
`x-langfuse-ingestion-version: 4` header. Network timeout is one second; batch
timeout is 1.5 seconds. Existing application flush/shutdown waits remain
bounded to two seconds. The batch queue is bounded; telemetry can be dropped
on overflow, network failure or runtime termination. The exporter may retry a
telemetry batch within its deadline; it never retries assistant business work.

For local application testing, explicitly loading this file with Node enables
the same provider in the server singleton, web routes and Slack worker. Use
isolated synthetic app settings. No Vercel environment variables are changed
by these commands or source edits.

## Receipts and acceptance

Every CLI attempt reserves a new ignored `data/stage3-cloud/smoke-<uuid>.json`.
A successful strict SDK flush records transport acceptance. Failures leave an
incomplete generic receipt without credentials or server error bodies. A
failed run may have sent partial telemetry; inspect the receipt and Cloud UI
before retrying. There is no automatic paid fallback.

`transportAccepted: true` does not establish indexing, correct UI rendering or
durable storage. The receipt deliberately keeps `uiVerified: false`. Inspect
both trace trees in Langfuse and save a screenshot containing only synthetic
metadata before declaring hosted tracing complete. Keep the original receipt
unchanged and record the UI review separately. Model tokens are scripted zeros;
receipt token totals are null and no live quality/cost claim is supported.

Cloud authentication, transport and independent Observations API v2 read-back
passed on 28 November 2026: two synthetic traces, 11 observations per selector.
The owner subsequently supplied a LangGraph Tree screenshot; visual review
passed and the exact image is embedded in the README. Legacy's UI has not been
separately reviewed. The earlier smoke receipt correctly retains
`uiVerified: false`; later screenshot acceptance is documented separately. See the
[ingestion checkpoint](../checkpoints/stage3-cloud-ingestion-2026-11-28.md) and the
earlier [implementation receipt](../checkpoints/stage3-cloud-exporter-2026-11-28.md).

The [30 November readable-outcome checkpoint](../checkpoints/stage3-readable-outcomes-2026-11-30.md)
records the new 17-observation claim/delivery-retry traces and their independent
API verification. Historical receipts and screenshots are preserved.

If the smoke fails with rejected credentials, confirm that both keys belong
to the Tokyo project. Keys from another region are not interchangeable with
Tokyo keys. Keep failed receipts, correct the private local configuration,
verify project authentication, then run a new attempt. Do not change the
approved destination automatically.

## Sources

Verified 28 November 2026:

- [Langfuse regions](https://langfuse.com/security/data-regions).
- [Hobby plan](https://langfuse.com/pricing).
- [OTLP endpoint, authentication and ingestion version](https://langfuse.com/integrations/native/opentelemetry).
- [Isolated tracing providers](https://langfuse.com/docs/observability/sdk/advanced-features#isolated-tracer-provider).
- Pinned installed OpenTelemetry exporter configuration and serializer source.
