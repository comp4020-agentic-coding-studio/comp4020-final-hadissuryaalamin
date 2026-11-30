# Hosted Preview acceptance — 23 November 2026

The native Git Preview passed 55 HTTP requests using synthetic fixtures. The
same suite passed against the local serverless handler connected to the real
Supabase database before the hosted run. No live model request or outbound
Slack message was sent.

| Field | Evidence |
|---|---|
| Vercel project | `prj_FgoWDlK5zt90xufs9Jwo0FNywm1C`, `staycrew-v2` |
| Deployment | `dpl_CYchuryxqt9UQJNLTshUdripK3B1`, READY, Preview, `syd1` |
| Source | Git commit `56f629950e41fcddfbb2123681277d792aa1eb59` |
| Supabase | `mjjpzokvfntkzamlcenk`, restricted runtime role, verified TLS |
| Private report | `data/vercel-preview/hosted-acceptance.json` |
| Local comparison | `data/vercel-preview/local-acceptance.json` |
| Webhook acknowledgement | 66 ms hosted; 18 ms local |
| Cleanup | Fixture rows removed; fingerprint of all pre-existing rows unchanged |

## Verified boundaries

| Flow | Result |
|---|---|
| Login, static assets, README, logout | HTTP responses and session behavior passed |
| Admin/Cleaner authorization | Cleaner property creation, review summary, and rank override denied; Admin claim denied |
| Competing claims | One HTTP 201 winner and one HTTP 409 loser for the same property |
| Release ownership | Another Cleaner denied; owner release succeeded |
| Competing requests at capacity | Three successful claims, fourth rejected for an awesome Cleaner |
| Rank changes | Normal has no slots; legend-to-awesome demotion retains slots 1–3 |
| Proposal confirmation | Exactly one consumption across two Supabase pools; tool execution was local, not inside Vercel's model loop |
| Slack signature | Invalid signature denied; signed challenge accepted |
| Webhook worker | Signed message acknowledged; job completed without calling the recovery endpoint |
| Duplicate webhook | Existing completed job retained with one attempt |
| Recovery | Hosted authenticated drain recovered an expired lease and encrypted reply checkpoint |
| Stale worker | Old lease could not checkpoint after recovery |
| Private payloads | Completed jobs cleared payload, response, and lease token |

The suite changes only uniquely named fixtures. It cleans them through scoped
SQL rather than the application's Cleaner-deletion endpoint, because that
endpoint correctly recomputes every Cleaner's ranking. It does not submit a
global monthly review batch against the shared Preview; that operation remains
covered by the isolated PostgreSQL/HTTP CI suite.

## Repeating the check

`scripts/verify-hosted-preview.mjs` reads the ignored Preview environment and
deployment record. For a hosted run, the owner creates a temporary share link
and saves it in `data/vercel-preview/share-url.txt`. The link is never committed
or printed. If Vercel copies a branch alias, verify its mapping with the Vercel
API and record `access_for_verification` with its origin, deployment ID, and
verification timestamp. The script refuses stale or mismatched alias records,
cross-origin redirects, non-Preview records, and post-import/cutover fixtures.

```powershell
node scripts/verify-hosted-preview.mjs --local-serverless
node scripts/verify-hosted-preview.mjs
```

After the run, the owner revoked the temporary link. An anonymous request was
redirected to Vercel's `/sso-api`, confirming that it no longer bypasses project
authentication. No protection setting was weakened.

## Remaining production acceptance

The Preview assistant returned its configured test stub. A later, separate
[staged Production acceptance](production-provider-acceptance-2026-11-23.md)
passed the real model's confirmation/cancellation loop and two real Slack
messages, using Production credentials. Both recovery checks were invoked
manually; a recurring production scheduler is not configured. Source backup,
owner access, and target export/restore rehearsal have since passed. A final
write-paused snapshot, private Admin credential, production import and its
export/restore, recurring recovery, and traffic/webhook cutover remain open.
Follow [the production cutover guide](../guides/production-cutover.md).
