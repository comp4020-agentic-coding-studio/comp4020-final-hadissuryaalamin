# Cleaner SOPs

These six English SOPs are working drafts for StayCrew. They describe proposed
cleaner procedures, not confirmed business policies or property-specific facts.
Until the owner approves them, development and RAG tests treat them as fictional
examples. They replace the invented Unit 1 and Unit 2 manuals/checklists.

| ID | Procedure | Document |
|---|---|---|
| SC-SOP-001 | Regular cleaning | [Regular Cleaning](regular-cleaning.md) |
| SC-SOP-002 | Lost property | [Lost and Found](lost-and-found.md) |
| SC-SOP-003 | Broken items and damage | [Broken Items and Damage Reporting](broken-items-and-damage-reporting.md) |
| SC-SOP-004 | Delayed access | [Delayed Access](delayed-access.md) |
| SC-SOP-005 | Choosing preferred properties | [Choosing Preferred Properties](choosing-preferred-properties.md) |
| SC-SOP-006 | Preparing an invoice | [Creating an Invoice](creating-an-invoice.md) |

## Owner review before use

Confirm the reporting channel and backup contact; approved lost-property storage
and retention; cleaning products, equipment and property-specific checklists;
access waiting/escalation limits; and invoice template, submission channel,
agreed rates, approved extras and payment terms. None of these values is assumed.
Replace placeholders through a reviewed revision and record the approval date.

## What StayCrew currently supports

Preferred-property claims, rank/slot checks and assistant proposal/confirmation
are implemented. A preferred claim does not establish a scheduled cleaning job.
StayCrew does not yet track cleaning completion, incident tickets, lost-property
inventory, access delays or invoices. Those SOPs use the Admin's agreed process
outside the app; no new application feature is implied by writing a procedure.

## RAG and learning scope

The source documents are general cleaner SOPs, with no property assignments.
The owner approved access for every signed-in Cleaner and Admin, including
Cleaners with no property claims. `manifest.json` explicitly marks each document
as `scope: "general"`; it contains no property IDs. Draft status remains in effect.

For an isolated local database, apply the versioned migrations, set the owner
ingestion connection privately in `RAG_DATABASE_URL`, then run:

```sh
pnpm docs:ingest knowledge/cleaner-sops/manifest.json
```

The ingestion command refuses remote hosts unless separately enabled. This
manifest alone is not approval for Production ingestion. On 25 November the
owner separately approved and completed Production publication of these six
sources as fictional drafts (31 chunks). General SOPs are shared with
signed-in staff, not anonymous visitors. Property-specific documents remain a
separate scope, restricted to Admin or the Cleaner currently claiming that
property. Existing account/property permissions and the disabled Preview role
were preserved during the release.
