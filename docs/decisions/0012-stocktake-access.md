# 0012: Stocktake roles and access

**Status:** accepted

## The situation

Stocktake adds two roles to StayCrew: **Storekeeper** and **Purchasing** (PRD §3).
[Decision 0002](0002-access-control.md) assumed there would only ever be an Admin
and Cleaners, so its "no finer roles" rule and its two-role table no longer
describe the application. This record defines the Stocktake boundary and
supersedes only those obsolete parts of 0002. The property, leaderboard,
assistant and Slack rules in 0002 are unchanged.

A person is still one row in `users` with one role. The role check now accepts
`admin`, `cleaner`, `storekeeper` and `purchasing`
(`supabase/migrations/20261212090100_stocktake_v2.sql`). Signing in still sets a
signed, HTTP-only session cookie, and the server resolves the current database
role on every request rather than trusting the cookie's copy.

## The rules

| Stocktake action | Admin | Storekeeper | Purchasing | Cleaner |
| --- | --- | --- | --- | --- |
| Maintain items, suppliers, categories and High TO | yes | no | no | no |
| Create Storekeeper and Purchasing accounts | yes | no | no | no |
| Start, save, confirm, add to, photograph, submit or discard a count | no | yes | no | no |
| Read Today | no | yes | no | no |
| Read counts and count history | yes | yes | yes | no |
| Read requests, statuses, reasons and evidence | yes | yes | yes | no |
| Approve, drop from, reject or reduce a request | no | no | yes | no |
| Record a delivery | no | yes | no | no |
| Read an image | yes | yes | yes | no |
| Run the hourly image purge | scheduler signature only | no | no | no |

The "No supplier" list is read-only for Purchasing: it has no approve, drop or
reject action, and the server refuses all three with `422 supplier_required`
(contracts §3.3).

## Where the server checks it

Every check is on the server. Pages hide controls a person cannot use, but a
hand-written request gets the same answer.

- `src/features/stocktake/routes.ts`: `stocktakeGuard(...roles)` wraps the
  shared `requireRole` as an `onRequest` hook, so a disallowed role gets 403
  before Fastify parses the body. Authentication runs first (401), then the
  role check (403), then the PostgreSQL availability check
  (`503 stocktake_unavailable`).
- Each route module owns its path and role table:
  `catalogue-routes.ts`, `account-routes.ts`, `count-routes.ts`,
  `request-routes.ts` and `image-routes.ts`. The operations they call
  (`catalogue.ts`, `accounts.ts`, `counts.ts`, `requests.ts`, `images.ts`)
  re-check the actor, so a direct call cannot skip the route guard.
- `src/features/stocktake/purge-routes.ts`: the internal
  `POST /api/internal/stocktake/purge` route is outside `/api/stocktake` and
  authenticates the scheduler signature (`staycrew:stocktake-purge:v1`), not a
  user session. It refuses the bearer fallback and returns 503 when
  `CRON_SECRET` is not configured.
- `src/features/stocktake/accounts.ts`: only `storekeeper` and `purchasing` can
  be created through Stocktake. A Cleaner account is never created there.

## Who did what

Every Stocktake change writes one permanent row to `staycrew.stocktake_events`
with the actor, action, before/after values and time (NFR-04). The same change
also writes one JSON audit line to stdout through `src/audit.ts`, like the rest
of the application. Passwords and image bytes are never written to either.

## Accepted boundaries

- **Existing WebSocket connections.** A manual role edit takes effect for a new
  upgrade, because the upgrade resolves the current database identity. An
  already-open socket keeps the identity it connected with until it reconnects.
  Stocktake does not use WebSockets; its pages poll. This is the accepted
  boundary recorded as ST-34.
- **Cached Slack replies after relinking.** The Slack worker rechecks the linked
  Cleaner before protected delivery, but a reply cached from an earlier attempt
  is not bound to the original recipient after a relink. This is the existing
  follow-up recorded as ST-40; role rechecking does not solve recipient
  identity binding.

## What this costs

- **Four roles, one per account.** A person who both counts and approves needs
  two accounts. The business accepted this in PRD §15.
- **The Admin cannot count.** Counting is a Storekeeper action, so the Admin
  reads counts but does not enter them. This keeps one owner for the count.
- **The audit log is not a table.** It depends on the hosting platform's log
  retention. `stocktake_events` is the permanent record.

## How it is checked

- `src/features/stocktake/stocktake-contracts.test.ts`: route ownership,
  401/403/503 order and direct-operation refusals.
- `spec/stocktake-access.test.ts`: the full access matrix against the running
  application, plus the existing feature boundaries.
- `spec/stocktake.test.ts`: Catalogue, High TO, counting and Today through the
  running app.
- `integration/postgres/stocktake-accounts.test.ts`: only Storekeeper and
  Purchasing accounts are created, and no password or hash is logged.
