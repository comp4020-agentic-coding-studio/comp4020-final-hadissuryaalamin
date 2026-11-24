# 0009: General cleaner SOPs are shared by signed-in staff

**Status:** accepted for local implementation; hosted migration pending review
**Date:** 24 November 2026

The owner replaced property manuals with general cleaner SOPs and explicitly
approved adapting access to that shared content. Any existing signed-in Cleaner
or Admin may search general SOPs, including a Cleaner with no property claims.
Property-specific documents retain the earlier Admin/current-claim restrictions.

Keep one private `staycrew.doc_chunks` table. A null `property_id` represents
general content; non-null IDs retain their foreign key and property scope.
Add a unique partial index for general source/chunk pairs because SQL's
ordinary uniqueness treats nulls as distinct. Do not promote existing property
documents to general content or remove backend-only RLS/privileges.

Require an explicit `scope: "general"` or `scope: "property"` in ingestion
inputs. General entries must not contain property IDs/names; property entries
must still match both ID and name. This prevents a missing ID from accidentally
publishing private property instructions as shared content. Serialize source
replacement for general documents using a transaction advisory lock.

`search_manuals` requires a question; omit `property_id` for general SOPs.
When an ID is provided, search only that property's permitted documents.
Do not broaden a denied property search into a general search. Derive account
eligibility from the database before embedding and again in retrieval SQL.
Return document scope explicitly with each source. General content is not
anonymous/public content; API session guards and Data API denial remain intact.

Ship an explicit general-SOP manifest. Ingest one copy of each draft in isolated
tests, not copies attached to invented units. Verify zero-claim access, anonymous
and unknown-account denial, property isolation, replacement/uniqueness, runtime
write denial and existing confirmation rules. Apply no hosted migration or
Production ingestion as part of this local change. No paid API evaluation.
