# Property documents and RAG

Stage 1 is implemented locally, with retrieval/contract checks on 24–25 November
and an initial approved live review on 25 November 2026. The owner-approved
[Production rollout](../migrations/stage1-rollout-2026-11-25.md) installed both RAG
migrations and 31 shared chunks from six fictional SOPs. Public login, access
controls and real native CPU retrieval on Vercel passed 14 acceptance checks.
See [ADR 0006](../decisions/0006-property-document-retrieval.md) for the stack
decision, [ADR 0007](../decisions/0007-multilingual-embeddings.md) for the owner-approved
multilingual model switch, [ADR 0008](../decisions/0008-multilingual-relevance-check.md)
for relevance checking, [ADR 0009](../decisions/0009-general-cleaner-sop-access.md)
for shared staff access, and [the evaluation record](../../evals/stage1/README.md) for evidence.

## Content and ingestion

The [six English cleaner SOP drafts](../../knowledge/cleaner-sops/README.md) cover
regular cleaning, lost and found, damage reporting, delayed access, choosing
preferred properties and creating an invoice. They replace the invented Unit 1
and Unit 2 manuals/checklists at the owner's request. Business-specific policies,
contacts, rates and waiting limits remain for owner review. Tests classify the
drafts as fictional examples until approved.

These are general cleaner procedures. The owner approved shared access for all
signed-in Cleaners/Admins, including accounts without property claims. The
[manifest](../../knowledge/cleaner-sops/manifest.json) marks each source explicitly
as general. General rows have a null property ID and are stored only once.
Property-specific manuals retain their earlier access restrictions. The owner
approved Production ingestion/publication with fictional labels retained;
these drafts do not establish approved real operating policies.

Prepare an explicit JSON manifest alongside private documents:

```json
[
  {
    "scope": "general",
    "source": "Approved cleaner SOP",
    "fictional": false,
    "file": "cleaner-sop.md"
  },
  {
    "scope": "property",
    "propertyId": 123,
    "propertyName": "Approved property name",
    "source": "Approved property house manual",
    "fictional": false,
    "file": "house-manual.md"
  }
]
```

Keep real documents, IDs, manifests and credentials under ignored `data/`.
Obtain the owner's permission before ingesting real content. Use stable source
labels: re-ingesting one scope/property/source replaces its chunks atomically.
Renaming a source creates a different source; delete the obsolete source
explicitly through an owner connection after reviewing the replacement.

The ingestion script accepts UTF-8 `.md`/`.txt`, at most 1 MB per document.
It requires explicit scope. General entries must not contain property IDs or
names; property entries must match both ID and exact name before writing. It
embeds each document before opening the replacement transaction, serializes
source replacement with a transaction advisory lock (plus the property lock
for property sources), and rolls back the
delete and inserts together on error. A manifest is a series of source-level
transactions; completed sources remain if a later source fails. Re-run safely
after fixing the failure. The script never creates properties or changes picks.

Set `RAG_DATABASE_URL` privately to the intended **owner ingestion** connection,
with the same TLS/CA rules as the PostgreSQL driver, then run:

```sh
pnpm docs:ingest path/to/reviewed-manifest.json
```

It refuses remote hosts unless `--allow-remote` is explicitly provided. That
flag is for a separately reviewed hosted ingestion; it does not identify a
safe database or replace approval. Do not use test-only fixture manifests
against Production. The CLI logs only aggregate chunk counts or a generic error.

## Embeddings and storage

`@huggingface/transformers` is pinned to 3.8.1. Both ingestion and search use
`Xenova/multilingual-e5-small` at revision
`761b726dd34fb83930e26aab4e9ac3899aa1fa78`, q8 CPU inference, one inference
thread, mean pooling and normalized 384-dimensional vectors. No embedding API
key or GPU is needed. Model files download from Hugging Face; document/query
text is processed locally on the app host. Retrieved text is sent to the
existing Anthropic answer API, with its ordinary usage costs.

Markdown headings separate topics. Longer sections use windows of at most 224
actual model tokens, including the `passage: ` prefix and special tokens, with
up to 24 words of overlap. E5 uses `passage: ` for document chunks and `query: `
for questions in every language; these purposes are explicit at each call site.
Inputs exceeding 512 tokens are rejected. The conservative 224-token chunk
budget remains useful for focused sections even though E5 supports longer text.
The original MiniLM measurements are retained as history, not current model
evidence. SOP text stays English; retrieval tests include Indonesian questions.

`staycrew.doc_chunks` stores property ID, source, fictional flag, SHA-256 of
the original document, chunk index/text, model identity, vector and ingestion
time. A foreign key removes chunks when their property is deleted. The unique
property/source/index constraint also indexes property filtering; a partial
unique source/index index prevents duplicate general chunks. The small
corpus uses exact cosine search rather than an approximate vector index.
Changing the embedding model requires re-ingesting sources; mismatched model
identities are excluded from search.

After a model change, re-ingest all intended sources through the owner ingestion
connection. Existing source replacement is atomic. The model identity includes
the E5 query/passage protocol, preventing old MiniLM vectors from being searched
as if they were compatible, despite having the same number of dimensions.
Each local integration run saves a synthetic `data/evals/sop-embeddings-*.json`
learning artifact containing source metadata, chunk text and the rebuilt vectors.

`RAG_MODEL_CACHE` overrides the writable cache location. Defaults are ignored
`data/models` locally and `/tmp/staycrew-models` on Vercel. Docker uses
`/data/models`. A cold process loads each model once; later requests reuse it.
Cache warmth is not guaranteed across Vercel instances. Installs skip CUDA via
`ONNXRUNTIME_NODE_INSTALL_CUDA=skip`; Docker now uses glibc-based Node 24 Debian
slim for ONNX's native CPU runtime. No browser model download is involved.

## Scope and assistant behavior

The assistant's `search_manuals(query)` tool is available to both existing roles
and searches shared cleaner SOPs only. It has no property parameter; unexpected
filters are rejected before retrieval. Property names in a procedure question
are context, not a reason to ask which property or search a private manual.
Authenticated `POST /api/assistant/sources` retains backend query/property
input and returns scoped source excerpts without calling Anthropic. It uses
the signed session identity and shared database authorization checks; source
inspection is not anonymous access. Invalid input returns 400, denied scope
403 and unavailable retrieval 503. This supports native hosted acceptance
without another paid answer-model request.
Omit the property ID to search general SOPs: every existing signed-in Cleaner
and Admin is eligible, with no claim requirement. Providing an ID searches only
that property's documents: Admin may read any existing property and Cleaner
only their current claims. Denied property requests do not fall back to general
content. Unknown/anonymous accounts get no documents. Database account roles
and picks determine scope, never model-supplied roles or lists. Scope is checked
before embedding and again in the SQL query. Each returned chunk identifies
its scope and nullable property ID.
The property/model/scope filter runs before cosine ranking. Up to four chunks
with cosine similarity at least 0.75 become candidates. E5 calibration found
relevant Indonesian and unrelated English scores overlap, so cosine alone
cannot reliably reject unrelated questions. A pinned multilingual cross-encoder
scores these already-permitted question/excerpt pairs on CPU and retains raw
relevance logits >= -3, ordered by relevance. The official model is
`cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`, revision
`1427fd652930e4ba29e8149678df786c240d8825`, using
`onnx/model_quint8_avx2.onnx`. Inputs exceeding its 512-token pair limit fail
closed. No tools or writes are available to this model. These thresholds are
measured development choices, not probabilities or guarantees of relevance.
Returned excerpts carry source, chunk ID, fictional flag and both scores.
The assistant-facing result also supplies a copyable citation string and omits
the internal section ordinal, avoiding two competing numeric identifiers.
Names and ownership from `get_properties` remain visible under existing
rules; that does not grant access to a manual. Backend property-source access
remains restricted; the assistant no longer offers that search path.

The backend database role receives SELECT only on chunks. Owner ingestion is
separate. Backend-only RLS is enabled; `anon`, `authenticated`, `service_role`
and PUBLIC have no chunk privileges. The schema remains outside the Data API.
Application Admin/Cleaner scope is enforced by the shared server query, as with
the existing session-based app; RLS identifies the backend group, not an
individual app account.

The existing assistant loop is shared by web chat and Slack. Its prompt treats
excerpts as untrusted evidence, requires missing-information acknowledgements
and citations such as `From: Regular Cleaning SOP [chunk 17].`, and explicitly
keeps fictional status in the source metadata. A post-search guard replaces replies with an unknown
response when no evidence exists or citations are absent/invented. It adds a
fictional-example label for plain-text callers without a source panel. Web answers
omit that prefix; fictional/draft status remains in source metadata.
The prompt asks for no fictional/draft heading, and the guard strips the known
English `Fictional example (draft SOP):` and `Fictional example:` prefixes after
validating the current-turn evidence. Documents remain fictional drafts, not
owner-approved policies. Indonesian `Sumber`/`potongan` citation markers are normalized
to `From`/`chunk` only after verifying the exact permitted source label and ID.
Comma-separated ID groups expand into individual citations only if every ID
matches that source in the retrieved evidence.
For web chat, the server removes validated citation markers from the reply and
returns a separate optional `sources` array containing source title, chunk ID,
fictional flag and exact retrieved `chunk_text`, once per cited chunk. Uncited
chunks and embedding metadata are not returned. Invalid citations still fail
closed without source disclosure. Excerpts come from retrieval, not model-written
quotations, and keep their original language.
The page displays a closed native `View sources` disclosure under the concise
answer. Opening it shows only the manual title above each excerpt; chunk IDs and
fictional status stay in metadata rather than the visible title. Excerpts are text, with a
leading Markdown heading marker removed for readability. It never renders source
HTML or document links. Sources are excluded from follow-up chat history; the
existing 4,000-character limit still applies to each conversational turn.
Slack/evaluation callers retain compact plain-text citations. No source ingestion,
schema change or new dependency is needed.
The prompt asks for the procedure directly, without a closing explanation about
general scope or applicability to a named property. This is model guidance,
not a semantic sentence filter. It also asks for the smallest necessary source
set, preferring a dedicated SOP over a broad checklist repeating the same fact.
Similarity and a valid
citation do not prove every generated claim is correct; live manual review
remains necessary. A missing fact inside a relevant chunk must still be
acknowledged. A checklist cannot establish live cleaning completion/readiness.

SQLite returns retrieval unavailable. PostgreSQL/model failures produce a
legible unknown response, without raw SQL, credentials or stack traces. No
new write tool exists. Existing turn-bound proposals and role guards still
govern business changes.

The unscored-cleaner fix adds `active_review_count` to assistant status and
leaderboard results, without changing public HTTP response shapes. The prompt
states that a null score does not mean no reviews: fewer than five active-period
reviews produces no score. It uses the returned rank, picks and remaining slots
instead of inventing review history or suggesting nonexistent claims to release.

## Local verification

The [initial 12-case live review](../../evals/stage1/live-review-2026-11-25.md)
found two citation failures and a safe waiting-limit retrieval miss. The
subsequent citation changes have free regression coverage; no second paid run
was performed. The original measured report is preserved.

A later [owner-supplied waiting-limit screenshot](../../evals/stage1/manual-waiting-limit-2026-11-25.md)
shows a correct answer with Delayed Access SOP's "Agree the next step" excerpt.
This manual Indonesian paraphrase passes qualitative source review. It does not
rerun the exact original question or revise its measured partial result.

For interactive testing with the real Claude API and isolated synthetic data,
use the [local RAG sandbox](local-rag.md). Startup does not call paid APIs;
chat messages sent manually do.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test:unit
pnpm check:postgres
pnpm eval --output data/evals/new-sqlite-replay.json
```

`check:postgres` creates a loopback-only tmpfs database from the pinned
pgvector 0.8.2 / PostgreSQL 17 image, applies all migrations and synthetic
fixtures, runs the separate Stage 1 retrieval set, then the existing HTTP
contracts. It removes the database afterward. New retrieval reports get unique
paths under `data/evals/stage1-retrieval-*.json`; paid answer APIs are not called.
The first uncached run needs public model-download access. Do not redirect these
commands to Production connection strings or reuse application databases.

## Hosted review and rollout gates

Supabase tools were checked. A read-only `list_extensions` on 24 November found
pgvector 0.8.2 available but not installed on the existing project. No dashboard
toggle is needed now: the reviewed SQL migration will enable it in `extensions`.
That was the pre-rollout state. On 25 November, the approved migrations installed
pgvector 0.8.2 and the six general sources in Production. Subsequent releases
should repeat the review/verification sequence below; do not reapply migrations
or overwrite content merely because this runbook lists the original steps.

1. Review `supabase/migrations/20261123182404_property_documents.sql`,
   `supabase/migrations/20261124054817_general_cleaner_sops.sql` and the
   application diff. It creates no property or document data, grants runtime
   SELECT only, and does not alter the disabled Preview role.
2. Provision a separate Preview database/project with synthetic accounts. Check
   Supabase tools and any quoted cost first; do not branch/copy Production
   jobs, Vault secrets or real data merely to test RAG. Do not restore Preview
   access to the Production database. Keep Vercel main auto-deploy disabled.
3. Apply all migrations there with an owner connection, inspect migration
   history and advisors, then configure a restricted Preview runtime login.
   Use the existing [PostgreSQL guide](postgresql.md) and current CLI help.
4. Prepare and ingest a reviewed synthetic general-SOP manifest; use synthetic
   properties only for property-specific fixtures. Build
   the app with CPU-only installation. Verify emitted-JS model loading, native
   dependency tracing, function bundle size, writable cache, cold/warm latency,
   memory and timeout limits on Vercel. Local results are not hosted acceptance.
5. Test Admin/linked Cleaner web and Slack retrieval, source labels, missing
   facts, denied properties, claims/release scope changes, proposal confirmation
   and queue recovery. A real Anthropic request needs a separately approved
   evaluation scope and budget. Never reuse Stage 0's completed paid approval.
6. Only after review/approval, back up the intended target, apply the new
   migration, ingest owner-approved real content with a reviewed Production
   manifest and deploy the tested artifact. Keep old Fly stopped. Recheck
   runtime privileges, Data API denial, advisors and actual scoped replies.

For an application rollback, retain the additive table while reverting the
application artifact. It is unused by the old runtime. Delete sources through
an owner connection if content is withdrawn. Do not drop the extension or
table while any deployed version uses it; broader database rollback requires
an explicit backup/restore decision.
