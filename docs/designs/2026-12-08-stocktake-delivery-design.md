# Stocktake and delivery for StayCrew — design

## Why

CanStay runs its stock the way most small operations do: a separate tool
(`stock.canstay.com.au`) in front of a Google Sheets workbook, reached with a
second sign-in (work email plus a one-time code). Counts stay on the counter's
device until someone presses "Save all changes", purchase requests leave as
Slack messages, and deliveries are reconciled by reading an order's Slack
thread next to a receipt.

That arrangement costs the team four things:

1. **No single record.** Who counted what, when, and against which target
   lives in a spreadsheet revision history, not in an auditable log.
2. **Work that can be lost.** A count session held on one device is gone if
   the tab closes before the save completes.
3. **Partial deliveries are fragile.** An order line carries requested,
   ordered, received and outstanding quantities; keeping those four in step by
   hand across two systems is where errors collect.
4. **Nobody else can see it.** A cleaner on site cannot ask what is below par,
   and an admin cannot see a shortfall until the workbook is opened.

StayCrew already solves these problems for cleaner performance: one sign-in,
role guards, an audit record of every change, live updates between open
screens, and an assistant that answers questions and proposes changes before
making them. Stock is the same shape of problem, so it belongs in the same
app rather than in a fifth tool with a fifth login.

## StayCrew as a tool hub

The user's larger intent, stated after the first draft of this design: StayCrew
should become what the CanStay dashboard is — one place holding several tools,
each a self-contained job. The CanStay dashboard holds about sixteen of them
(stocktake, lost and found, owner contract, owner onboarding, property
onboarding, listing builder, expenses, cleaner onboarding, cleaner
performance, cleaning, maintenance, people, bin scheduler, marketing, market
data, check-in complaints).

StayCrew today is one of those jobs: cleaner performance — ranks, reviews,
property picks, and the assistant over them. This work adds the second,
**Stocktake and Delivery**, and at the same time turns the app's shape from
"one tool" into "a hub that happens to hold two tools", so the third through
sixteenth are additive rather than a rewrite.

What that means concretely:

- A **tool registry** in one place: slug, name, one-line description, status
  (`live` / `in testing`), icon, which roles may open it, and its entry page.
  Adding a tool later is a row plus its pages.
- A **hub page** after sign-in, listing the tools the signed-in person may
  open, as cards in the CanStay style (name, status, "Open …").
- **Tool-scoped navigation**: the sidebar shows the pages of the tool you are
  in, plus a way back to the hub. Cleaner-performance pages keep their current
  nav, now grouped under that tool.

Author's call on where sign-in lands: the hub. With two tools it already does
real work, and it is the end state the user described ("nanti ketika masuk,
tergantung mau ke mana"). Stocktake and Delivery is one click from there. If
the user would rather land straight in Stocktake and Delivery while only two
tools exist, that is a one-line default and the rest of this design is
unchanged.

## Goals

- StayCrew presents its work as tools: a registry, a hub page listing the
  tools a person may open, and navigation scoped to the tool they are in.
  Two tools exist at the end of this work — Cleaner Performance (the current
  app, regrouped, with no change to how it behaves) and Stocktake and
  Delivery (new).
- An Admin keeps a catalogue of stock items: name, category, unit of measure,
  par (the target quantity to hold), and the usual supplier.
- A stocktake session is started for one of two types — **Stock** or
  **Capital Linen** — by a named person, counted item by item, and finished.
  Each count is saved to the server as it is entered, not at the end.
- After a session, the app shows the shortfall per item (par minus counted)
  and groups it by supplier into a draft purchase order.
- An Admin places an order. Each line carries requested, ordered, received and
  outstanding quantities.
- A delivery is recorded against an open order: quantity received per line,
  who received it, and a note. Partial deliveries are normal; outstanding is
  recomputed from the delivery records, never typed in.
- A soiled-linen report records supplier sheets that arrived dirty. It records
  the issue only: it changes nothing about stock, orders or deliveries.
- Every write is audited, broadcast to open screens, and visible to the
  assistant as a read tool.

## Non-goals

- **No buying.** The app never places a real order with a supplier, never
  touches payment, and never sends money. "Placed" is a status a human sets
  after they have ordered elsewhere, exactly as the CanStay tool works today.
- **No Google Sheets.** StayCrew keeps its own records; there is no sync back
  to the CanStay workbook.
- **No third tool.** The registry is built so the other fourteen CanStay jobs
  can follow, but none of them is built here, and no placeholder cards for
  them appear on the hub.
- **No change to how cleaner performance behaves.** It is regrouped under a
  tool and reached from the hub; its pages, rules and API stay as they are.
- **No per-property stock.** One store. Items are not tracked per property.
- **No photos in v1.** The CanStay catalogue is largely "Photo pending"
  anyway. Image upload is a later pass.
- **No barcode scanning, no supplier catalogue import, no price tracking.**
- **No expected-delivery tracking numbers in v1** (the CanStay tool's
  "Expected deliveries" list of Alibaba tracking numbers). Deferred, below.

## Anti-goals

The work has failed, even if every test passes, if:

- a stock quantity can change without a record of who changed it and when;
- a count session can be half-saved and silently lost;
- outstanding quantities can drift away from the sum of recorded deliveries;
- a cleaner can place or alter an order.

## Constraints

From the existing codebase, which this must fit rather than reshape:

- Fastify server (`src/server.ts`), plain HTML pages in `public/` with
  `shell.js` for the nav — no framework, no build step.
- One data model, two backends: SQLite locally (`src/db/schema.ts`, idempotent
  migrations run at startup) and PostgreSQL when `DATABASE_URL` is set
  (`src/db/postgres-repository.ts`). Any new table must be added to both.
- Roles are `admin` and `cleaner`, enforced by `requireRole` in
  `src/auth/guards.ts`; the session cookie is HMAC-signed.
- Changes and refusals are written to the audit log (`src/audit.ts`).
- Live updates go through `src/realtime/broadcast.ts`.
- Assistant writes must use the existing propose → confirm → execute flow
  (`src/assistant/tools/`); nothing executes on the first message.
- Course rules: no ambient or floating background animation; never ship a
  phone number.
- `pnpm check` (typecheck, unit tests, HTTP/WebSocket contracts) must stay
  green, and the new behaviour gets contract tests in `spec/`.

## Approaches

Three ways to build this were considered.

**A. Full replica.** Everything the CanStay tool has: catalogue with photos,
sessions, counts, purchase orders, in-transit tracking, expected deliveries
with supplier tracking numbers, past deliveries, soiled linen, plus a CSV
import for the 232-item catalogue. Trades: closest to what the team uses
today, but the widest surface to test, and the parts under least daily use
(tracking numbers, photos) cost as much as the parts under most.

**B. The counting-and-receiving loop (recommended).** Catalogue, scheduled
sessions, counts, shortfall, purchase orders with partial deliveries, soiled
linen. Drops photos and expected-delivery tracking numbers from v1. Trades:
covers the daily loop end to end and keeps the four quantities on an order
line correct, at the cost of looking slightly thinner than the CanStay tool
on the deliveries tab.

**C. Stock-movement ledger.** Model every event — a count, a receipt, a
consumption — as a signed movement, and derive on-hand from the ledger.
Trades: the most faithful long-term model, and the only one that could later
answer "how fast do we burn bin liners", but it is a bigger build, and the
team's actual process is a periodic recount rather than continuous issue
tracking, so the ledger's main benefit goes unused at first.

**Chosen: B.** It delivers the loop that is painful today (count → shortfall →
order → partial receipt) while leaving the deferred pieces easy to add: C's
ledger can be layered on later by treating counts and deliveries as the first
two movement types, and A's extras are additive tables.

This choice is the author's call; the user asked for the questions to be
answered rather than put to them.

## How it works

### Data model

New tables, added to both the SQLite migration list and the PostgreSQL schema:

| Table | Columns |
| --- | --- |
| `stock_items` | `id`, `name`, `category`, `unit`, `par` (nullable — "no par set" exists in the source tool), `supplier` (nullable), `stocktake_type` (`stock` \| `capital_linen`), `active` (default true) |
| `tool_access` | `user_id`, `tool_slug`, `tool_role` (`sr_buddy` for this tool), `granted_at`, unique on (`user_id`, `tool_slug`) |
| `stocktake_sessions` | `id`, `type` (`stock` \| `capital_linen`), `status` (`open` \| `finished`), `counted_by` (user id — the name is read from the account, never typed), `started_at`, `finished_at` (nullable) |
| `stock_counts` | `id`, `session_id`, `item_id`, `quantity`, `counted_at`, unique on (`session_id`, `item_id`) |
| `purchase_orders` | `id`, `reference`, `supplier`, `status` (`draft` \| `requested` \| `placed` \| `received` \| `cancelled`), `created_from_session_id` (nullable), `requested_by` / `requested_at` (nullable), `slack_channel` / `slack_message_ts` (nullable — the request's message), `placed_by` / `placed_at` (nullable), `created_at` |
| `purchase_order_lines` | `id`, `order_id`, `item_id`, `requested`, `ordered`, unique on (`order_id`, `item_id`) |
| `deliveries` | `id`, `order_id`, `received_by`, `notes`, `created_at` |
| `delivery_lines` | `id`, `delivery_id`, `order_line_id`, `quantity` (> 0) |
| `soiled_linen_reports` | `id`, `reported_by`, `arrival_date`, `sheet_type`, `pieces`, `delivery_reference` (nullable), `notes` (nullable), `created_at` |

**Received and outstanding are never stored.** Received for a line is the sum
of its `delivery_lines.quantity`; outstanding is `ordered − received`. This is
the anti-goal about drift, enforced by construction.

An order becomes `received` when every line's outstanding reaches zero. A
delivery that leaves something outstanding keeps the order `placed` — that is
the partial case, and it needs no separate state.

### Rules

- A session is per type. Only items whose `stocktake_type` matches are
  countable in it, mirroring the source tool's disabled rows.
- One open session per type at a time. Starting a second returns a legible
  refusal rather than a second set of numbers for the same shelf.
- Counts save per item, immediately, and may be corrected while the session is
  open. Finishing freezes them.
- Shortfall for an item = `par − quantity`, floored at zero; items with no par
  never appear in a shortfall.
- Finishing a session generates the request orders itself, one per supplier,
  with each line's `requested` from the shortfall, and posts each to Slack in
  the same step, leaving them in `requested`. An Admin later sets `ordered`
  per line and marks the order `placed` — requested and ordered differ in the
  real tool (a line can be requested 4, ordered 1).
- Cancelling a `requested` order, or reopening the session behind it, posts a
  cancellation reply in that order's Slack thread. An order already `placed`
  cannot be cancelled this way; that is a conversation with the supplier, not
  a state change.
- Finishing is idempotent: a session already finished never produces a second
  set of orders or a second message, however many times the request arrives.
- A supplier with no shortfall produces no order and no message. A session
  that finds nothing short says so and posts nothing.
- The stocktake schedule (which type is counted on which weekday, and the
  11am linen cut-off) is configuration in the tool module, not a table; it is
  displayed, never enforced.
- A delivery cannot receive more than a line's outstanding quantity.
- Soiled-linen reports stand alone: no foreign key to an order, and an
  explicit note on the form that nothing else changes.

### Who does this: SR Buddies

Counting is a named job, not something every account does. The person who
walks the shelves is an **SR Buddy**. Not every user is one, and being one is
what opens this tool.

StayCrew's account roles stay `admin` and `cleaner` — they describe the
person's place in the business and the whole app depends on them. Tool access
is a separate, smaller thing, because a hub of sixteen tools cannot grow one
global role per tool:

- `tool_access(user_id, tool_slug, tool_role)` — one row per person per tool.
  For this tool, `tool_role` is `sr_buddy`.
- An Admin grants and removes it, on the existing Cleaners page (a checkbox
  per person) — the same place ranks and Slack IDs are already managed.
- The hub lists a tool when the signed-in person is an Admin or holds a row
  for it. Its pages and API refuse anyone else with the app's usual 403.

So an SR Buddy may be a cleaner account, an office account, or anyone else the
Admin picks; the grant is what matters, not the role.

**The counter's name is never typed.** The CanStay tool asks "Your name"
because it has no accounts; StayCrew knows who is signed in, so a session
records the signed-in user and shows their name back.

| Action | Admin | SR Buddy | Other accounts |
| --- | --- | --- | --- |
| Edit the catalogue and par levels | yes | no | no |
| Start/finish a session, enter counts | yes | yes | no |
| View shortfall | yes | yes | no |
| Send a request order to Slack | yes | yes | no |
| Mark an order placed, edit or cancel it | yes | no | no |
| Record a delivery | yes | yes | no |
| File a soiled-linen report | yes | yes | no |
| View orders and deliveries | yes | yes | no |

### The working week

The team counts Monday to Thursday, because that is when linen and the
Woolworths order can still go out that week. The catalogue says which day
each stocktake type belongs to (CanStay: Capital Linen before 11am, Stock not
on Tuesdays).

Author's call: the schedule is **shown, not enforced**. The session picker
says what today's scheduled count is and marks an off-schedule one as such;
it never blocks a count. Stock runs on real days, and a tool that refuses a
Friday recount after a delivery error is a tool people stop using.

### From count to Slack request

The whole point of the count is the order it produces:

1. The SR Buddy signs in and opens Stocktake and Delivery from the hub.
2. They pick today's stocktake — Stock or Capital Linen.
3. They count. Each entry saves as it is typed; their name is on the session
   already.
4. On finish, the app computes the shortfall (`par − counted`, floored at
   zero) and **creates the request order automatically**, split into one
   request per supplier, because Woolworths, the linen supplier and Bunnings
   are separate errands. Example line: tissue, par 40, counted 38, short 2
   boxes.
5. The same Finish sends each request to the team's Slack channel, one
   message per supplier. No preview screen, no second tap.
6. The Slack message's timestamp is stored on the order as its reference, so
   the order in the app and the thread in Slack point at each other — the
   same trick the CanStay tool uses (`Supplier reference: Slack C07H…`).
7. The finish screen then shows what went out, with each message's text and a
   link to its Slack thread.

**Send on finish, decided by the user.** The author's concern was that this is
the one step leaving the app for a real team channel, so a miscount reaches
everyone; the user chose immediate sending anyway, for the fewest taps in a
job done standing at a shelf. Two things carry that weight instead of a
confirm screen:

- **Finish says what it does.** The button reads "Finish and send request",
  and the shortfall is on screen above it as it is counted, so the SR Buddy
  sees what will go out before pressing anything.
- **A miscount is correctable, loudly.** Cancelling a `requested` order posts
  a short correction as a reply in that order's own Slack thread ("Request
  cancelled — recount in progress"), so the channel never carries a stale
  request with no follow-up. Reopening a finished session cancels its
  requests the same way.

Nothing here buys anything. The Slack message is a request to a human, exactly
as it is at CanStay today.

A sketch of the message:

```
Stock request · Woolworths · Mon 8 Dec
From the Stock count finished by Dani at 9:42am

• Tissue (box) WGAC TISSUE 12 — 2   (par 40, counted 38)
• Shampoo — 12                      (par 70, counted 58)
• Salt — 4                          (par 14, counted 10)

Order #014 in StayCrew · reply here once it is ordered
```

### Screens

Three new pages, in the existing shell:

- `public/tools.html` — the hub. Cards for the tools this person may open,
  each with name, one-line description, status chip, and an "Open …" link,
  read from the registry. No placeholders for tools that do not exist.

Then the two pages of the new tool, plus nav entries:

- `public/stock.html` — the counting screen. Header shows the session type
  picker and who is counting; then a category filter, a search box, and the
  item list with par and the last count. Mirrors the source tool's layout
  closely enough that a counter who has used it needs no retraining.
- `public/orders.html` — admin-facing. Three sections: draft orders waiting to
  be placed, placed orders (expandable to lines showing requested / ordered /
  received / outstanding, with a "record a delivery" form), and completed
  orders. Soiled-linen reporting sits at the bottom of this page.

### API

All routes behind the existing guards, all writes audited and broadcast:

```
GET    /api/tools                       tools this session's role may open
GET    /api/stock/items                 list, filterable by type/category
POST   /api/stock/items                 admin
PATCH  /api/stock/items/:id             admin
POST   /api/stock/sessions              start (type)
GET    /api/stock/sessions/current      open session for a type, with counts
PUT    /api/stock/sessions/:id/counts   upsert one item's count
POST   /api/stock/sessions/:id/finish   freeze, build the requests, send them
GET    /api/stock/shortfall             latest finished session per type
POST   /api/orders/:id/request          resend a request that failed to post
POST   /api/orders                      admin, blank order outside a session
PATCH  /api/orders/:id                  admin, edit lines / place / cancel
GET    /api/orders                      list by status
POST   /api/orders/:id/deliveries       record a delivery (lines + receiver)
POST   /api/soiled-linen                file a report
GET    /api/soiled-linen                list
```

### Assistant and Slack

Read tools only in v1: `get_low_stock` (items below par from the latest
finished session) and `get_open_orders` (placed orders with outstanding
lines). Both respect the caller's role, as the existing tools do, so the same
questions work from the Slack channel for a linked cleaner.

Outgoing request messages reuse `src/slack/client.ts` (`chat:write` into
`SLACK_CHANNEL_ID`) — the same bot that already answers cleaners. If Slack is
not configured or the post fails, the order stays `draft`, the screen says so
in plain words, and the SR Buddy can retry; the count and the order are never
lost because a message did not go out.

Assistant-driven writes are deliberately out of v1: counting is a physical
task done on the screen in front of the shelf, and ordering is an Admin
decision. When they are added, they go through propose → confirm → execute
like every other write.

### Realtime

Broadcast on: count saved, session finished, order placed, delivery recorded.
A second screen watching the orders page sees an outstanding quantity drop as
soon as the delivery is saved.

### Fit with the existing code (checked against the repository)

- **Audit** is not a table: `audit()` in `src/audit.ts` writes one JSON line
  per event to stdout with `audit: true`, `actor`, `role`, `via`, `action`,
  `outcome`, `detail`. Stock writes use `via: "web"` and action names in the
  same style as the existing ones.
- **Realtime** is `broadcast({ type, payload })` from
  `src/realtime/broadcast.ts` — an in-memory socket registry, so new event
  types cost nothing but a name. `public/realtime.js` decides what a page
  refetches on each type.
- **Navigation** comes from the `NAV` table in `public/shell.js`, keyed by
  role. It becomes keyed by tool and role: the sidebar renders the current
  tool's pages (`<body data-tool>` says which, as `data-page` already says
  which page), with a "Tools" link back to the hub above them. The existing
  admin and cleaner entries move under the `cleaner-performance` tool
  unchanged, so no current page changes its URL.
- **The landing page** is decided by `destinationFor()` in
  `public/index.html`, which returns `/home.html` for everyone today. It
  becomes `/tools.html`. That is the whole routing change; swapping it back
  to a single tool later is the same one line.
- **The registry** is one module used by both sides: the server (to decide
  what a role may open, and to serve the hub's list) and `shell.js` (to draw
  the nav). Slug, name, description, status, icon, roles, entry page.
- **Two backends** means every new query is written twice: SQLite statements
  beside the existing ones, and the matching methods on `PostgresRepository`
  (`src/db/postgres-repository.ts`), which `src/db/index.ts` selects when
  `DATABASE_URL` is set. `pnpm check:postgres` must pass as well as
  `pnpm check`.

## What is left to the builder

- Exact table/column naming and index choices, provided both backends match
  and the migration stays idempotent.
- Whether the shortfall calculation lives in a new `src/stock/` module or
  beside the repository — a new module is the natural fit, mirroring
  `src/ranking/`.
- Page markup details within the existing stylesheet's tokens; no new visual
  language, no background animation.
- Seeding: a small example catalogue for local development, not the CanStay
  232-item list.

## Seed data: the real CanStay catalogue

The user chose to start from the real list rather than invent one, and asked
for it to come from the running tool rather than from the Sheets workbook. It
was read out of the tool's own screens on 8 December 2026 (reading only — no
count was started, nothing was saved, no supplier action was called) and
written to two tab-separated files, which are gitignored because they are
client data:

- `data/import/canstay-stock-items-2026-12-08.tsv` — 232 rows:
  `name`, `category`, `par`, `has_photo`. Categories: Onboarding 67,
  Cleaning 44, Consumables 30, Containers 29, SR & Clutch 25, Non-capital
  linen 15, Deep clean 12, Capital Linen 10.
- `data/import/canstay-item-suppliers-2026-12-08.tsv` — 48 rows:
  `name`, `supplier`, `unit`, recovered from the lines of orders #001 and
  #002, the only place the tool shows them.

So an **importer is part of v1**, not deferred: a script that reads these two
files, upserts `stock_items` by name, and leaves `supplier` and `unit` null
where the second file has no row.

What the import cannot fill, and how that is handled:

- **183 of 231 items have no supplier and no unit.** The catalogue page shows
  them as "supplier not set"; a request order groups those under an
  "Unassigned" heading rather than guessing a shop, and an Admin fills them in
  over time. A later stocktake is not blocked by a missing supplier.
- **Par carries a unit for Capital Linen** ("100 bundles"). The importer
  splits that into `par` = 100 and `unit` = `bundles`.
- **Two items are both named "Double Tape"** (SR & Clutch, par 2 and par 4).
  Importing by name alone would merge them, so the importer keys on
  name + category + par and flags the collision for the Admin to rename.
- **Photos are not imported** — only the `has_photo` flag, as a note for later.
- **Stocktake type** is derived: Capital Linen category → `capital_linen`,
  everything else → `stock`, matching which items the source tool enables in
  each session.
- Past counts, the SR Buddy list, and order history are **not** imported;
  StayCrew starts its own history from the first count.

## Deferred, in order

1. A fuller import from the Sheets workbook (supplier and unit for every
   item), if the workbook is ever exported.
2. Expected deliveries with supplier tracking numbers, and the
   "incomplete delivery" flag.
3. Item photos.
4. A stocktake schedule (the source tool's Mon–Thu, "Capital Linen before
   11am" banner) and a reminder when a scheduled count has not happened.
5. Assistant write tools for counts and orders.
6. The movement ledger from approach C, if consumption reporting is ever
   wanted.
7. The remaining CanStay jobs as tools three onward — lost and found,
   expenses, maintenance, bin scheduler, market data and the rest — each a
   registry row plus its own pages, in whatever order the user wants them.
