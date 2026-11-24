# Manual waiting-limit source review — 25 November 2026

The owner supplied a screenshot from the live web assistant after the source-title
refinement. The question shown was:

> Kalau tidak bisa masuk properti, harus menunggu berapa lama?

## Observed result

The answer states that the Delayed Access SOP sets no fixed waiting period. It
asks the cleaner to obtain Admin instructions on waiting, an approved alternative
access method, rescheduling or leaving. It also states that the Admin must confirm
the waiting limit and backup contact. No duration in minutes is invented.

The expanded source panel shows **Delayed Access SOP**, with the **Agree the next
step** excerpt. The visible excerpt supports those claims and matches the
corresponding section of `documents/cleaner-sops/delayed-access.md`.

Qualitative outcome: **pass for this manually observed Indonesian paraphrase**.
The previously discussed retrieval miss is not present in this observed reply.
The second answer paragraph repeats the Admin referral; that is a wording issue,
not evidence of a retrieval failure in this example.

## Limits and comparison

The original paid case used a different question:

> Kalau akses terlambat, harus menunggu tepat berapa menit sebelum pulang?

It ran as a synthetic Cleaner and returned `no_matches`; its original partial
result remains unchanged in `live-2026-11-25.json` and the associated review.
This new screenshot does not rerun that exact case or establish robustness for
all paraphrases, roles or conversation histories. The session identity, raw model
trace, query rewrite, scores, latency and token usage were not supplied. No chunk
ID is inferred from the title-only source display.

No new API request, paid evaluation, runtime change or hosted mutation was
initiated to record this review. The screenshot was supplied in the conversation;
no image artifact or new raw trace was saved. Frozen v1 reports and the original
Stage 1 measured results are preserved unchanged.
