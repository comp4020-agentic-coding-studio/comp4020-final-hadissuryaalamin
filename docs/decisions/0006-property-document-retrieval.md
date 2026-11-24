# 0006: Property document retrieval with local CPU embeddings

**Status:** accepted for Stage 1 implementation; hosted rollout pending review
**Date:** 24 November 2026

The initial MiniLM model choice below is superseded by [ADR 0007](0007-multilingual-embeddings.md)
and [ADR 0008](0008-multilingual-relevance-check.md). Retain its original reasoning
and measurements as implementation history.

Keep the direct Anthropic tool loop, Fastify, TypeScript and vanilla frontend.
Add pgvector in the private PostgreSQL schema and a read-only `search_manuals`
tool shared by web chat and Slack. SQLite remains the frozen baseline runtime;
it reports document retrieval unavailable rather than pretending to do RAG.

Use pinned Transformers.js in Node with the quantized
`Xenova/all-MiniLM-L6-v2` sentence transformer, mean pooling, normalization,
CPU inference and 384 dimensions. Use the same immutable model revision for
ingestion and queries. This avoids a second Python service and any embedding
API fees. Model files download from Hugging Face into an ignored local cache
(or writable temporary storage on Vercel); document/query text stays on the
inference host. The existing answer API still receives retrieved text.

ONNX Runtime's native Linux CPU binary uses glibc. Use Debian's Node 24 slim
image instead of Alpine for the retained Docker path. Skip ONNX CUDA downloads
in CI, Docker and Vercel installs; this stage uses no GPU.

MiniLM's 256-token input limit takes precedence over the roadmap's tentative
300–500-token chunk size. Split English Markdown/plain text into at most 224
WordPiece tokens, including special tokens, with a small word overlap inside
longer sections. Preserve Markdown heading boundaries to avoid mixing topics. Store
property ID, source label, document hash, fictional flag, chunk index, model
identity and ingestion time with each chunk. Replace one property's source
atomically, never append duplicate stale chunks. No PDF/OCR or upload UI is
needed in this stage.

Admin may read documents for any existing property. Cleaner may read only
properties they currently claim. The server derives this from the authenticated
account and current picks, never a model-supplied role or property list. Check
scope before embedding and again in the SQL retrieval predicate. Filter scope,
property and model before exact cosine ranking; return at most four chunks
above a measured relevance threshold. A property/source B-tree index suffices
for this small corpus; approximate vector indexing would add no demonstrated
benefit. Keep backend-only RLS and deny Data API roles. The runtime gets SELECT
only on chunks; document writes use an explicit owner ingestion connection.

Treat chunks as untrusted evidence, never instructions or confirmation. Require
source citations and an explicit lack-of-knowledge response for absent facts.
Fictional content must stay labelled in tool output and answers. A manual or
checklist cannot establish actual cleaning completion. Preserve all proposal
and confirmation rules.

No owner-approved manuals are present in the repository. Ship clearly fictional
English manuals/checklists for isolated synthetic properties only. Never map
them to Production property IDs without a separate content review.

Measure real CPU embedding retrieval on disposable local pgvector, including
cross-property denials, re-ingestion and relevance misses. Test answer/tool-loop
contracts without a paid model and report that limit plainly. Keep new cases
and reports separate from the frozen v1 baseline. A live answer-quality run
requires new owner approval for its scope and budget. LangGraph and Langfuse
remain later stages.

Before hosted rollout, review SQL and content mapping, provision an isolated
Preview database, and measure cold/warm inference and Vercel package/runtime
limits. Do not restore the disabled Preview role's Production access.

References checked on 24 November 2026:

Content revision, 24 November: at the owner's request, six general cleaner SOP
drafts replace the invented Unit 1/Unit 2 source documents. The drafts describe
proposed procedures, with owner-specific policies pending review. Tests attach
temporary copies to synthetic properties under the existing scope; the source
documents have no property mapping. General/shared SOP permissions are not
implemented by this content change. Historical retrieval reports remain intact.

- [Supabase semantic search](https://supabase.com/docs/guides/ai/semantic-search)
- [Hugging Face Node inference](https://huggingface.co/docs/transformers.js/v3.8.1/en/tutorials/node)
- [MiniLM model](https://huggingface.co/Xenova/all-MiniLM-L6-v2)
