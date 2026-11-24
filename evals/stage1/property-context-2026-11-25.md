# General procedures with property context — 25 November 2026

The owner reported a Production conversation where "what if I have a wallet in
property" prompted a property clarification, "King01" led to an unknown, and
"what if I have wallet guest" returned the general lost-property procedure.
Read-only database inspection confirmed King01 exists (ID 3) and has no
property-specific document chunks. General Lost and Found content is available.
The wording about not finding King01 was therefore unsupported: missing private
documents do not establish a missing property.

The output suggests that property context was mistaken for a request for a
private property manual. The deployed system prompt distinguished general and
property searches, but did not explicitly define that merely naming a property
does not change a general procedure's scope. The frontend also forwards earlier
assistant questions and source citations as plain-text history. The final answer
appeared to reuse those citations; actual Production tool calls were not retained,
so that specific execution path cannot be proved from the pasted transcript.

## Local changes prepared

- Prompt/tool metadata explicitly keeps lost-property and other general
  procedures in general scope, including named-property context. Search queries
  describe the procedure without property names/IDs. Following the owner's
  request to remove property-specific instructions, the assistant tool now
  accepts only `query` and searches shared SOPs. Its schema disallows extra
  fields and runtime dispatch rejects unsupported filters before retrieval.
  The system prompt no longer offers unit-specific searches or asks users to
  identify a property for a manual search.
- History guidance corrects an unnecessary earlier property clarification and
  retrieves the underlying procedure again. Earlier assistant content is not
  evidence or proof that procedures vary between properties.
- Each procedural answer requires a fresh search according to the prompt. The
  backend now also rejects source citations with no retrieval in the current
  turn, closing the concrete historical-citation validation bypass. It does not
  semantically classify every uncited procedural answer.
- Backend/source-API property authorization remains unchanged. The assistant
  cannot select that path. An unsupported tool filter is rejected, not silently
  broadened to general documents.

## Regression coverage and limits

Scripted assistant-loop cases cover the initial wallet question and a property-
name follow-up after an incorrect clarification. They inspect the prompt and
verify the query-only general tool contract, source validation, fictional label,
and absence of proposals. A separate scripted case rejects copied historical
citations without a new tool call. Guard tests cover grouped/Indonesian markers
with no current-turn evidence. Additional coverage rejects unsupported filters
before retrieval; backend property denial tests remain intact.

These are free unit/protocol contracts, not evidence that live Claude now always
chooses the right search. No paid API request was made and no frozen evaluation
rubric or report was changed. These changes were subsequently deployed under
the owner's explicit request as `dpl_FJPt6ssU5nMTJihwpDfu43HrU6cK`; Vercel reports
READY and resolves the Production domain to that artifact. All 61 source hashes
match the reviewed package. No new live Claude answer was generated for this
release, so deployment verification does not measure model behavior.
Before the general-only tool change, TypeScript, 335 unit tests, 43 real PostgreSQL tests and 19 HTTP/WebSocket
contracts passed. The final prompt wording also passed the focused 18-case
assistant/source regression suite. These checks used no paid model calls.

After removing the property-specific assistant path, TypeScript, 336 unit tests,
43 real PostgreSQL tests and 19 HTTP/WebSocket contracts passed. The PostgreSQL
run used a disposable local database with synthetic fixtures and scripted model
responses. Private reports are in `data/evals/general-only-unit.json` and
`data/postgres-tests/fd9752e1-7a10-45fa-bca3-d4c78b6bcd9b/`.
