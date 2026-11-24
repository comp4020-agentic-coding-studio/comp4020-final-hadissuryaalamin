# 0007: Multilingual embeddings for English cleaner SOPs

**Status:** accepted for local implementation; hosted rollout pending review
**Date:** 24 November 2026
**Supersedes:** ADR 0006's embedding model, input protocol and similarity threshold

The owner wants Indonesian questions to retrieve English cleaner SOPs and has
approved rebuilding document embeddings. Prefer multilingual retrieval over
MiniLM's smaller download. Keep CPU inference, Transformers.js 3.8.1, Fastify,
PostgreSQL, 384-dimensional storage and current property permissions.

Use `Xenova/multilingual-e5-small`, the ONNX conversion of
`intfloat/multilingual-e5-small`, pinned to revision
`761b726dd34fb83930e26aab4e9ac3899aa1fa78`. Use q8, mean pooling and normalized
vectors. E5 requires `passage: ` before document chunks and `query: ` before
search questions, including non-English questions. Encode these prefixes in
the model identity so old vectors cannot be mistaken for compatible data.
All embed callers must choose their input purpose explicitly.

Keep heading-based chunks with a conservative 224-token budget, counting the
passage prefix and special tokens using the new tokenizer. Reject embedding
input over E5's 512-token limit instead of truncating. Re-embed every source
with the new model and input protocol. The existing atomic source replacement
and model-identity filter prevent mixing embedding spaces; no schema migration
is required merely because both models have 384 dimensions.

E5 cosine scores are concentrated differently from MiniLM's. Recalibrate the
relevance threshold using local positive and unrelated-topic controls before
calling the switch verified. Preserve previous reports and record the new
English/Indonesian retrieval measurements separately. A threshold on this small
development corpus does not establish general relevance or answer accuracy.

Use only local CPU inference and disposable databases with synthetic mappings.
Keep SOP documents in English. Indonesian strings are evaluation questions,
not a translation of application UI or documentation. Preserve scope denial,
source labels, fictional-draft status, frozen v1 evidence and all confirmation
rules. General/shared SOP permissions remain separate work. No paid answer
evaluation or Production change is authorized by this model switch.

References checked on 24 November 2026:

Calibration update: overlapping scores confirmed that one cosine threshold was
insufficient. [ADR 0008](0008-multilingual-relevance-check.md) records the extra
CPU relevance check before its implementation.

- [E5 model card and required prefixes](https://huggingface.co/intfloat/multilingual-e5-small)
- [Pinned ONNX model revision](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78)
