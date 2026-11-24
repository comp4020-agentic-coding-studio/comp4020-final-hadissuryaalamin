# 0008: Check E5 candidates with a multilingual cross-encoder

**Status:** accepted for local implementation; hosted acceptance pending
**Date:** 24 November 2026

Local E5 calibration found overlapping cosine scores: a relevant Indonesian
lost-property question scored 0.773, while an unrelated English square-root
question scored 0.828 against invoice text. A single cosine threshold cannot
separate both. Keep the E5 embedding choice and current access rules, but do
not treat its compressed score range as reliable evidence of relevance.

Retrieve at most four candidates above cosine 0.75 after property/account/model
filtering, then score each question/excerpt pair with the existing CPU ONNX
runtime. Use the multilingual cross-encoder
`cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`, revision
`1427fd652930e4ba29e8149678df786c240d8825`, official
`onnx/model_quint8_avx2.onnx` weights. Return only pairs with raw relevance
logit >= -3, ordered by that logit. The initial zero cutoff rejected relevant
procedures. Calibration found expected answer chunks at -2.34 or above and
off-topic controls at -4.29 or below, motivating the -3 cutoff. This is a development threshold,
not a calibrated probability. Validate positive and off-topic controls in both
languages, retain measured failures, and do not claim general accuracy.

The second model reads only already-permitted candidates. It has no tools or
write access. Missing/failed model loading fails closed. Reject overlong paired
input rather than silently truncating. Both models remain local CPU inference;
no paid service or new package is introduced. The second model increases cache,
memory and per-question latency, so native Linux and hosted resource acceptance
must be repeated before release. This does not enable shared/global SOP access.

Reference: [official model card and pair-scoring usage](https://huggingface.co/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1).
