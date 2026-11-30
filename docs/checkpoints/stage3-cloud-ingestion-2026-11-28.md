# Stage 3 checkpoint: Tokyo Cloud ingestion verified

Date: 28 November 2026 (Australia/Sydney).

## Result

The local synthetic claim demonstration now reaches the owner's Langfuse
Cloud Hobby project in Tokyo. The official exporter completed its strict
flush, and the Observations API v2 returned both newly created trace trees.
This establishes transport acceptance and API-visible ingestion. The owner
subsequently supplied a screenshot of the selected LangGraph trace, which was
visually reviewed and embedded in the README. Legacy remains API-verified;
its UI was not separately inspected. The original transport receipt retains
`uiVerified: false`; this later review is recorded separately below.

The Cloud demonstration used unchanged assistant/evaluation code. The later
screenshot update only adjusts README image URL rendering so the public asset
works in both GitHub and the app's `/readme/` page. HEAD remains
`7424519dd0dcabab4d6fbf4a0eace477783ebab7` and matched a direct read of
`origin/main` before execution. Existing uncommitted Stage 3 work was preserved.
No commit, push, deployment or Production configuration change occurred.

## Attempts and authentication

The first `pnpm trace:stage3` attempt completed both synthetic local claim
scenarios but failed export. A separate read-only project authentication check
returned HTTP 401 from Tokyo. The failed receipt was retained and no automatic
resend was launched.

The owner then replaced the private local keys with the Japan project's keys.
A new project authentication check returned HTTP 200. One new smoke attempt
completed successfully at approximately 10:33 AEDT. It sent two traces, one
per selector, and kept all earlier receipts. Keys were read only from the
ignored local file and were not printed or added to source control.

The CLI's PowerShell redirection log includes a `NativeCommandError` rendering
for pnpm's command announcement on stderr. On the successful attempt pnpm's
exit code was zero, the strict flush completed and the independent API read
passed. The formatting entry was not an exporter failure.

## Observed execution

Each selector used a fresh in-memory SQLite fixture and the loopback scripted
model. The real tools proposed a claim on synthetic Unit 4 and executed it
only after the second confirmation message. Assertions checked final owner
Alice, an empty pending-proposal store and exactly two usage rows per fixture.
Both loopback servers and databases were closed afterward.

The API read was restricted to the successful receipt's start/end window,
the synthetic outer requests and their trace IDs. There were exactly two
roots and 22 observations, with no extra page of results:

| Observation | Legacy | LangGraph |
| --- | ---: | ---: |
| Synthetic outer request | 1 | 1 |
| Assistant requests: proposal and confirmation | 2 | 2 |
| Model generations | 4 | 4 |
| Tools | 2 | 2 |
| Finalization | 2 | 2 |
| Total | 11 | 11 |

The following is the observed structure for each mode, with private trace and
project IDs omitted:

```text
assistant.request (synthetic evaluation wrapper)
  assistant.request (proposal)
    call_model (GENERATION: scripted-replay)
    tool (TOOL: propose_claim_property)
    call_model (GENERATION: scripted-replay)
    finalize (SPAN)
  assistant.request (confirmation)
    call_model (GENERATION: scripted-replay)
    tool (TOOL: execute_pending_action)
    call_model (GENERATION: scripted-replay)
    finalize (SPAN)
```

API checks confirmed every child has an existing parent, exactly one physical
root per trace, expected observation names/types/model, both tool names,
completed timing ranges and no ERROR observations. Every generation's input,
output and total usage was zero, as expected from the scripted model.

All returned observation input/output fields were empty, user/session identity
fields were absent, and neither project key appeared in the observation data.
The root metadata contained only the approved synthetic/channel/mode fields
and SDK scope/static service metadata. Source code and prior loopback export
tests enforce the broader allowlist; this particular scenario exercised no
document retrieval or document excerpts.

## Evidence

New ignored receipts, preserving every earlier run:

- Failed smoke: `data/stage3-cloud/smoke-e10c3e9e-509c-44b5-9511-adc225997880.json`.
- Initial 401 auth check: `data/stage3-cloud/auth-check-c06efcad-aa03-48d4-86c2-aac5e12e9e00.json`.
- Updated 200 auth check: `data/stage3-cloud/auth-check-3a0928ab-2ca4-40a0-8240-2081066a5040.json`.
- Successful transport: `data/stage3-cloud/smoke-c9740945-6a8d-400d-ba2d-3b95dcc8cfcd.json`.
- Independent observation review: `data/stage3-cloud/api-review-0e95aa98-9930-424f-a2ea-33f024031a33.json`.
- Command logs: `data/stage3-cloud/cloud-smoke-first.log` and
  `data/stage3-cloud/cloud-smoke-japan.log`.

The private API review retains authenticated UI links and actual observation
IDs. Repository documentation uses only aggregate counts and the logical tree.
No credentials or private project identifiers are published here.

The last implementation checks remain 459 unit tests and 19 running-server
HTTP/WebSocket contracts per selector, with a 36/36 category evaluation per
selector. The full unit/category suites were not repeated for the screenshot's
README-only image rendering adjustment. TypeScript and all 19 HTTP/WebSocket
contracts passed again per selector, including both shipped invariants.
Additional assertions fetched the rendered screenshot URL and verified PNG
content type and byte-for-byte identity with the supplied image. Both disposable
apps stopped. The review receipt is
`data/stage3-cloud/screenshot-http-review-67810385-172d-4acb-8d8b-8bcd8d4d4155.json`,
with logs at `data/stage3-cloud/screenshot-http-contracts.log`.
The actual four-message smoke and Cloud read-back are the new hosted acceptance
checks here.

## Screenshot review (28 November 2026)

The owner supplied the selected trace's Tree view in chat and asked whether
it was the expected result. Visual inspection confirms the evaluation wrapper,
two nested assistant requests and their `call_model`, `tool`, `call_model`,
`finalize` children: 11 observations in total. The displayed outer duration is
0.42 seconds, with child requests of 0.41 and 0.01 seconds, matching the
previously API-verified LangGraph example. The image does not show the trace ID,
mode or expanded tool metadata; those details come from the selected-link
context and the independent API review.

The exact supplied PNG is saved unchanged as
[`public/images/langfuse-stage3-langgraph-2026-11-28.png`](../../public/images/langfuse-stage3-langgraph-2026-11-28.png)
and embedded in the README. It is 476 by 889 pixels, 34,551 bytes, SHA-256
`7aaf7c35fb873f4e6ba84ae64025d08f31b83645d295872af1c60209a1899aaf`.
No project/account identifiers, conversation content or credentials are visible.
This is the owner's actual screenshot, not a reconstructed trace illustration.

The LangGraph tree UI check and single README screenshot requirement are now
satisfied. This does not establish Legacy's UI, retrieval rendering, model
detail panels, Production lifecycle behavior or live model performance.

## Remaining acceptance

No paid model calls, real Slack delivery, hosted application database access
or Production telemetry enablement occurred. Model choices and replies were
scripted. Receipt tokens remain null; generation zeros do not measure live
token efficiency or cost. The Stage 1 live result remains 9 pass, 1 partial,
2 fail.

The Cloud API confirms observations were readable at verification time, and
the supplied screenshot confirms the selected LangGraph tree rendering. These
do not establish permanent durability, hosted SOP retrieval traces, actual
Vercel termination/flush behavior or live model quality. An actual GitHub CI
run is still open.
Production rollout requires separate owner instructions. Keep Stage 3 open
until its remaining acceptance evidence has been recorded.

Reference: [Langfuse Public API and Observations v2](https://langfuse.com/docs/api-and-data-platform/features/public-api)
and the Tokyo instance's public OpenAPI specification, checked on 28 November
2026. Observations v2 is the documented real-time read path for OTLP ingestion.
