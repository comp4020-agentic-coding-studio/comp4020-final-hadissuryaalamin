# General-only SOP assistant release — 25 November 2026

The owner explicitly requested immediate deployment after reviewing the change
to shared SOP search. Production `https://staycrew-v2.vercel.app` initially resolved to
READY deployment `dpl_FJPt6ssU5nMTJihwpDfu43HrU6cK`, hosted in `syd1` for the
existing `staycrew-v2` project (`prj_FgoWDlK5zt90xufs9Jwo0FNywm1C`).

The subsequent source-title refinement below is now the active artifact;
the general-only routing behavior remains in place.

## Released behavior

The assistant's `search_manuals` schema accepts only `query`. Runtime dispatch
rejects unsupported filters before retrieval. The prompt no longer offers a
property-specific manual search or asks which property for a SOP procedure.
History guidance recovers a procedure after an earlier unnecessary clarification;
the answer guard rejects historical citations without current-turn retrieval.
The served README also includes the completed Stage 1 status.

Backend property-document authorization, Admin/Cleaner roles and action
proposal/confirmation rules remain intact. No database migrations, document
ingestion, environment-variable changes, protection changes or paid model calls
were performed for this release.

## Evidence and limits

- TypeScript passed; 336 unit tests, 43 real PostgreSQL tests and 19 HTTP/WebSocket
  contracts passed using isolated synthetic fixtures and scripted model responses.
- The reviewed package contains 61 allowlisted files and zero known secret matches.
  Four files differ from the prior active release: `README.md`,
  `src/assistant/client.ts`, `src/assistant/tools.ts`, and `src/rag/answers.ts`.
- All 61 Vercel source file identifiers match the reviewed local SHA-1 hashes;
  the file listing is complete, with no extra or omitted files.
- Vercel completed the build in 26 seconds and reports READY. Deployment metadata
  for `staycrew-v2.vercel.app` confirms it points to the new artifact.
- The initial error/fatal runtime-log query returned no groups. This short,
  potentially idle window does not establish answer quality or ongoing health.
- Verification inspected platform metadata, build logs and source hashes. No
  deployed-page fetch or live Claude answer-quality retest was performed.

This release uses the reviewed uncommitted working tree based on
`41b4816af412faade3c7988e36ff2ac8e9d1237f`; no Git push was performed.
Private deployment receipts are under `data/archive/stage1-general-release/`.
Frozen baseline and previous paid evaluation reports remain unchanged.

## Rollback

The prior verified RAG artifact is `dpl_32fBdcnEbpMS6t4zYLa2gmvW5X57`.
Promote that artifact if rollback is needed; no database restoration is required.
The older documentation-only artifact `dpl_D66hPKEGesApBjnbk8Rwibs7DDRb` was not
promoted; its README update is included in this newly approved release.

## Follow-up: original source excerpts

After testing the live wallet answer, the owner requested visible chunk contents
with the manual reference and removal of the closing property-scope explanation.
Release `dpl_2JZqJU2egGK7nsu7qqjFmVH28TDk` is READY in `syd1` and now serves
`staycrew-v2.vercel.app`. Its deployment host is
`staycrew-v2-kj9cuyspb-hadisssurya-1225.vercel.app`.

Only `src/assistant/client.ts` and `src/rag/answers.ts` differ from the previous
artifact. Validated citations now include `Source excerpt (original):` and the
exact retrieved text, once per cited chunk. Uncited text is not shown, and an
invented source/ID still produces an unknown without source disclosure. The
prompt asks for the procedure directly and omits closing scope commentary.
This instruction is model guidance; no semantic sentence filter was added.

TypeScript, 337 unit tests, 43 PostgreSQL tests and 19 HTTP/WebSocket contracts
passed. The Vercel build completed in 14 seconds. The complete 61-file remote
source listing matches the reviewed local SHA-1 hashes. Domain metadata confirms
activation; the initial error/fatal log query returned no groups, which is not
an ongoing health measurement. No deployed-page fetch or paid Claude retest was
performed. No database, ingestion, environment or protection changes were made.

Private receipts are under `data/archive/stage1-excerpts-release/`; isolated test reports
are `data/evals/source-excerpts-unit.json` and
`data/postgres-tests/10017f00-ccf4-4017-8877-cea7f013580d/`. The immediate rollback
artifact is `dpl_FJPt6ssU5nMTJihwpDfu43HrU6cK`; no data restoration is needed.

## Follow-up: expandable source panel

The owner reported that raw inline excerpts made the response worse. Release
`dpl_7vV7F2WfFVxeJdU9ETWiaWLfZMRu` is now READY in `syd1` and serves
`staycrew-v2.vercel.app`; its host is
`staycrew-v2-cirnaai3m-hadisssurya-1225.vercel.app`.

The web API now returns a compact reply with a separate optional `sources` array
from successfully validated current-turn citations. The page shows a closed
native `View sources` disclosure containing the manual title, chunk ID, fictional
status and retrieved excerpt. Text is inserted with `textContent`; source HTML
and links are not executed. A leading Markdown heading marker is removed only
for display. Uncited sources and embedding/internal scope metadata are omitted;
source excerpts are excluded from chat history. Slack/evaluation callers retain
compact plain-text citations. The prompt prefers a topic's dedicated SOP over
a broad checklist repeating the same fact; this guidance is not a semantic
source-selection guarantee.

Four files differ from the prior artifact: `public/home.html`,
`src/api/assistant.ts`, `src/assistant/client.ts` and `src/rag/answers.ts`.
All 61 remote source hashes match the reviewed package. TypeScript, 339 unit
tests, 43 PostgreSQL tests and 19 HTTP/WebSocket contracts passed. JSDOM executed
the actual page script and verified a closed/openable disclosure, literal HTML
display and exclusion of excerpts from follow-up history. The short initial
error/fatal runtime-log query returned no groups. No full-browser visual test,
deployed-page fetch or new paid model request was performed.

Private receipts are in `data/archive/stage1-source-panel-release/`; test reports are
`data/evals/source-panel-unit.json` and
`data/postgres-tests/4f4030af-b5c2-4e8f-ac2d-8387a09fc7ba/`. No database,
ingestion, environment or protection changes were made. Rollback artifact:
`dpl_2JZqJU2egGK7nsu7qqjFmVH28TDk` (application-only rollback).

## Follow-up: draft status in source details

The owner accepted the expandable source panel and requested removal of the
`Fictional example (draft SOP)` answer heading. Production is now served by READY
deployment `dpl_EUfc4Ugsz333PbuwrTmoe7vY9Tgo` in `syd1`, host
`staycrew-v2-ncpx55git-hadisssurya-1225.vercel.app`.

The web prompt asks for no fictional/draft heading. After validating citations,
the guard omits its forced label and removes known English heading variants from
the web reply. The source disclosure and metadata still identify fictional drafts;
the documents have not become approved policies. Plain-text callers retain their
fictional label because they do not have a source panel.

Only `src/assistant/client.ts` and `src/rag/answers.ts` differ from the prior
artifact. TypeScript, 340 unit tests, 43 PostgreSQL tests and 19 HTTP/WebSocket
contracts passed, covering both generated-heading removal and retained source
metadata. All 61 remote source hashes match. The build completed in 14 seconds;
domain metadata confirms activation. The initial error/fatal log query returned
no groups, a short-window result rather than an ongoing health measurement.

Private receipts are in `data/archive/stage1-source-label-release/`; test reports are
`data/evals/source-label-unit.json` and
`data/postgres-tests/4832084c-d74d-4499-b8c6-ba0d6a2ab3f5/`. No schema, ingestion,
environment or protection changes, deployed-page fetch, full-browser visual test
or new paid model request were performed. Rollback artifact:
`dpl_7vV7F2WfFVxeJdU9ETWiaWLfZMRu` (application-only rollback).

## Follow-up: source titles only

The owner requested `Lost and Found SOP` instead of a title containing the chunk
ID and fictional-draft annotation. Source headings now render the manual title
alone; the metadata and draft document status are unchanged. The model prompt
and code comment were aligned with this presentation.

Production now serves READY artifact `dpl_GtkJ2FrEJTapYPLe82mChSMSNPay` in `syd1`,
host `staycrew-v2-hy75hpp49-hadisssurya-1225.vercel.app`. All 61 source hashes
match the reviewed package; three files differ from the prior artifact:
`public/home.html`, `src/assistant/client.ts` and `src/rag/answers.ts` (comment).
TypeScript and 18 focused DOM/source/assistant tests passed. Build duration:
15 seconds. Domain metadata confirms activation. The initial error/fatal log
query returned no groups, which does not establish ongoing health.

No database, ingestion, environment, protection or paid-model changes were made.
Full PostgreSQL/HTTP suites were not repeated for this presentation-only change;
the prior 43/19 checks remain the latest backend evidence. No deployed-page fetch
or full-browser visual check was performed. Private receipts:
`data/stage1-source-title-release/`. Rollback:
`dpl_EUfc4Ugsz333PbuwrTmoe7vY9Tgo` (application-only).
