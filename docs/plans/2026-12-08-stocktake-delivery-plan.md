# Stocktake and Delivery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn StayCrew into a hub of tools and add the second one — Stocktake and Delivery: count stock against par, turn the shortfall into per-supplier request orders posted to Slack, and receive deliveries (including partial ones) against those orders.

**Architecture:** A tool registry plus a `tool_access` grant table decides who sees which tool; the hub page and the nav read it. The stock tool is a new `src/stock/` module (catalogue, sessions, shortfall, orders, deliveries) behind new `/api/stock/*`, `/api/orders*` and `/api/soiled-linen` routes, with two plain pages. Received and outstanding quantities are always derived from delivery rows, never stored.

**Tech Stack:** Node 24, Fastify 5, TypeScript, better-sqlite3 (local) and `pg` (hosted) behind `ApplicationDatabase`/`PostgresRepository`, vanilla HTML/JS in `public/`, vitest for unit and contract tests, existing `src/slack/client.ts` for Slack posts.

**Spec:** `docs/designs/2026-12-08-stocktake-delivery-design.md`

## Global Constraints

- Every new table goes in **both** backends: the idempotent `MIGRATIONS` list in `src/db/schema.ts` (SQLite), **a new dated file in `supabase/migrations/*.sql`** (PostgreSQL — this is where the hosted schema lives, not `src/db/postgres.ts`), and the matching methods on `PostgresRepository` in `src/db/postgres-repository.ts`. The new table must also be revoked from the Supabase Data API roles (`anon`, `authenticated`, `service_role`) the way the existing migrations do, and added to the expected-table list in `src/db/schema.test.ts`. `pnpm check` and `pnpm check:postgres` must both pass.
- SQLite cannot `ADD COLUMN IF NOT EXISTS`; follow the existing `PRAGMA table_info` pattern for any column added to an existing table.
- Account roles stay `admin` and `cleaner`. Tool permission is `tool_access(user_id, tool_slug, tool_role)`; for this tool `tool_role` is `sr_buddy`.
- Every write calls `audit({ actor, role, via: "web", action, outcome, detail })` from `src/audit.ts` (stdout JSON line, not a table) and broadcasts with `broadcast({ type, payload })` from `src/realtime/broadcast.ts`.
- Received = sum of `delivery_lines.quantity`; outstanding = `ordered − received`. Neither is ever stored.
- The app never buys anything. `placed` is a status a human sets; Slack messages are requests to people.
- No ambient or floating background animation. Never ship a phone number.
- Refusals answer with a legible message, never silence; 401 without a session, 403 without the grant.

## Review Focus

1. **A second open session for the same type** — starting one while another is open must refuse with a message naming the open session, not create a second set of numbers (Task 5).
2. **Items with no par** (`Pump - Handwash (Foam)` and 10 others) — must never appear in a shortfall or an order line, and must still be countable (Task 6).
3. **Over-receiving** — a delivery line larger than that order line's outstanding quantity must be refused, so outstanding can never go negative (Task 8).
4. **Slack unreachable on finish** — the counts and the orders must survive; orders stay `draft`, the screen says so, and the resend endpoint works (Task 7).
5. **A signed-in account with no grant** — every `/api/stock/*`, `/api/orders*` and `/api/soiled-linen` route must 403, and the hub must not list the tool (Tasks 2, 4).

---

## File structure

| File | Responsibility |
| --- | --- |
| `src/tools/registry.ts` | The tool list (slug, name, description, status, icon, roles, entry) and `toolsFor(role, grants)` |
| `src/tools/access.ts` | Read/write `tool_access`, `hasToolAccess(db, userId, slug)`, the `requireTool(db, slug)` guard |
| `src/api/tools.ts` | `GET /api/tools`, admin grant routes |
| `src/stock/catalogue.ts` | Items: list, create, update, par and supplier |
| `src/stock/sessions.ts` | Sessions and counts: start, upsert count, finish |
| `src/stock/shortfall.ts` | `shortfallFor(session)` and grouping by supplier |
| `src/stock/orders.ts` | Order and line reads, status transitions, derived received/outstanding |
| `src/stock/deliveries.ts` | Recording deliveries, over-receive refusal, auto-complete |
| `src/stock/soiled-linen.ts` | Soiled-linen reports |
| `src/stock/slack-request.ts` | Compose and post the request message; cancellation reply |
| `src/api/stock.ts` | `/api/stock/*` routes |
| `src/api/orders.ts` | `/api/orders*` and `/api/soiled-linen` routes |
| `scripts/import-stock-items.ts` | One-off importer for the two TSVs in `data/import/` |
| `public/tools.html`, `public/stock.html`, `public/orders.html` | The hub and the two tool pages |
| `spec/stock.test.ts` | HTTP/WebSocket contracts for the whole tool |

---

### Task 1: Tool access table and registry

**Files:**
- Create: `src/tools/registry.ts`, `src/tools/registry.test.ts`, `src/tools/access.ts`, `src/tools/access.test.ts`
- Modify: `src/db/schema.ts`, `src/db/postgres.ts`, `src/db/postgres-repository.ts`

**Interfaces:**
- Produces: `TOOLS: readonly Tool[]` where `Tool = { slug: string; name: string; description: string; status: "live" | "in-testing"; icon: string; roles: readonly Role[]; entry: string }`; `toolsFor(role: Role, grants: readonly string[]): Tool[]`; `hasToolAccess(db, userId: number, slug: string): Promise<boolean>`; `grantTool(db, userId, slug, toolRole)`; `revokeTool(db, userId, slug)`; `grantsFor(db, userId): Promise<string[]>`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/tools/registry.test.ts
it("lists cleaner-performance for every signed-in role", ...)
it("lists stocktake-delivery for an admin with no grant", ...)       // admin sees all
it("hides stocktake-delivery from a cleaner with no grant", ...)
it("shows stocktake-delivery to a cleaner holding the grant", ...)

// src/tools/access.test.ts
it("returns false before a grant and true after one", ...)
it("is idempotent: granting twice leaves one row", ...)
it("revoking a grant that does not exist is not an error", ...)
```

- [ ] **Step 2: Run them and watch them fail** — `pnpm vitest run src/tools --config vitest.unit.config.ts`, expect "Cannot find module".
- [ ] **Step 3: Add the `tool_access` migration** to `src/db/schema.ts` (`user_id` REFERENCES `users(id)` ON DELETE CASCADE, `tool_slug`, `tool_role`, `granted_at`, UNIQUE on `(user_id, tool_slug)`) and the same table plus its methods to the PostgreSQL side.
- [ ] **Step 4: Implement `registry.ts` and `access.ts`** with the two registry rows: `cleaner-performance` (entry `/home.html`, roles admin+cleaner) and `stocktake-delivery` (entry `/stock.html`, admin plus grant holders).
- [ ] **Step 5: Tests pass** — same command, expect PASS.
- [ ] **Step 6: Commit** — `feat: add the tool registry and per-user tool access`

---

### Task 2: Tools API and the admin grant control

**Files:**
- Create: `src/api/tools.ts`, `src/api/tools.test.ts`
- Modify: `src/build-app.ts` (register the routes), `public/cleaners.html` (SR Buddy checkbox per row)

**Interfaces:**
- Consumes: Task 1's `toolsFor`, `grantsFor`, `grantTool`, `revokeTool`.
- Produces: `GET /api/tools` → `{ tools: Tool[] }` for the signed-in role; `PUT /api/tools/:slug/access` (admin) body `{ user_id, granted }` → `{ granted: boolean }`; exported `requireTool(db, slug)` preHandler (the guard needs the database handle; a Fastify preHandler has no other route to it).

- [ ] **Step 1: Write the failing tests** — `GET /api/tools` 401 with no session; a cleaner without the grant gets one tool; after `PUT`, two; `PUT` from a cleaner is 403 and leaves the grant unchanged.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Implement the routes**, auditing each grant change (`action: "tool-access"`, detail naming the person and tool) and broadcasting `{ type: "tool-access" }`.
- [ ] **Step 4: Add the checkbox** to the cleaners table, next to the Slack member ID field, saving through the new route.
- [ ] **Step 5: Tests pass.**
- [ ] **Step 6: Commit** — `feat: serve the tool list and let an admin grant tool access`

---

### Task 3: The hub page, tool-scoped nav, and the landing redirect

**Files:**
- Create: `public/tools.html`
- Modify: `public/shell.js` (NAV keyed by tool, "Tools" link, `data-tool` on body), `public/index.html` (`destinationFor()` → `/tools.html`), every existing signed-in page (add `data-tool="cleaner-performance"`)

**Interfaces:**
- Consumes: `GET /api/tools`.

- [ ] **Step 1: Write the failing test** — `public/shell.test.ts` style (jsdom, as the existing UI tests do): with `data-tool="stocktake-delivery"`, the sidebar renders that tool's pages and a link back to `/tools.html`, and does not render the cleaner-performance pages.
- [ ] **Step 2: Run it and watch it fail.**
- [ ] **Step 3: Rework `NAV`** into `NAV[tool][role]`, keeping every current admin and cleaner entry under `cleaner-performance` with unchanged URLs.
- [ ] **Step 4: Build `tools.html`** — one card per tool from `GET /api/tools`: name, description, status chip, "Open …" link. No cards for tools that do not exist.
- [ ] **Step 5: Point `destinationFor()` at `/tools.html`.**
- [ ] **Step 6: Tests pass, and `pnpm check` is green.**
- [ ] **Step 7: Commit** — `feat: land on a tool hub and scope the sidebar to one tool`

---

### Task 4: Stock catalogue — table, module, API

**Files:**
- Create: `src/stock/catalogue.ts`, `src/stock/catalogue.test.ts`, `src/api/stock.ts`, `src/api/stock.test.ts`
- Modify: `src/db/schema.ts`, `src/db/postgres.ts`, `src/db/postgres-repository.ts`, `src/build-app.ts`

**Interfaces:**
- Consumes: `requireTool(db, "stocktake-delivery")` from Task 2, on every route in this task.
- Produces: `StockItem = { id: number; name: string; category: string; unit: string | null; par: number | null; par_unit: string | null; supplier: string | null; stocktake_type: "stock" | "capital_linen"; active: boolean }`; `listItems(db, filter?: { type?, category? })`; `createItem(db, input)`; `updateItem(db, id, patch)`. Routes `GET /api/stock/items`, `POST /api/stock/items` (admin), `PATCH /api/stock/items/:id` (admin).

- [ ] **Step 1: Write the failing tests** — list filters by type and category; create rejects a blank name and a negative par; update can clear a par to null; `POST` from an SR Buddy who is not an admin is 403; `GET` from an account with no grant is 403.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Add the `stock_items` migration** to both backends.
- [ ] **Step 4: Implement the module and the three routes**, auditing and broadcasting `{ type: "stock-items" }` on each write.
- [ ] **Step 5: Tests pass.**
- [ ] **Step 6: Commit** — `feat: add the stock item catalogue`

---

### Task 5: Sessions and counts

**Files:**
- Create: `src/stock/sessions.ts`, `src/stock/sessions.test.ts`
- Modify: `src/db/schema.ts`, `src/db/postgres.ts`, `src/db/postgres-repository.ts`, `src/api/stock.ts`, `src/api/stock.test.ts`

**Interfaces:**
- Produces: `startSession(db, { type, userId })` → `{ ok: true; session } | { ok: false; reason: "already-open"; session }`; `openSession(db, type)`; `saveCount(db, sessionId, itemId, quantity)` (upsert, refuses a closed session, refuses an item of another type); `finishSession(db, sessionId)` → frozen session. Routes `POST /api/stock/sessions`, `GET /api/stock/sessions/current?type=`, `PUT /api/stock/sessions/:id/counts`.

- [ ] **Step 1: Write the failing tests** — a second start for the same type refuses and names the open one (**Review Focus 1**); the two types can be open at once; a count saves, then a corrected count replaces it; a count against a finished session is refused; a count for a `capital_linen` item in a `stock` session is refused; an item with par `null` is countable (**Review Focus 2**); the session records the signed-in user and no typed name.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Add the `stocktake_sessions` and `stock_counts` migrations** (unique on `session_id, item_id`) to both backends.
- [ ] **Step 4: Implement the module and the three routes**, broadcasting `{ type: "stock-count" }` per saved count.
- [ ] **Step 5: Tests pass.**
- [ ] **Step 6: Commit** — `feat: add stocktake sessions and per-item counts`

---

### Task 6: Shortfall and request-order generation

**Files:**
- Create: `src/stock/shortfall.ts`, `src/stock/shortfall.test.ts`, `src/stock/orders.ts`, `src/stock/orders.test.ts`
- Modify: `src/db/schema.ts`, `src/db/postgres.ts`, `src/db/postgres-repository.ts`

**Interfaces:**
- Produces: `shortfallFor(db, sessionId)` → `{ item: StockItem; counted: number; short: number }[]`, `short = max(par − counted, 0)`, items with `par === null` excluded (**Review Focus 2**); `buildRequestOrders(db, sessionId)` → one `PurchaseOrder` per supplier, items with no supplier grouped under `"Unassigned"`; `received(order)` and `outstanding(line)` derived, never stored.

- [ ] **Step 1: Write the failing tests** — par 40 counted 38 gives short 2; counted above par gives nothing; an uncounted item counts as zero counted; three suppliers produce three orders; items with no supplier land in one "Unassigned" order; a session with nothing short produces no orders.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Add the `purchase_orders` and `purchase_order_lines` migrations** to both backends, with the status set `draft | requested | placed | received | cancelled`.
- [ ] **Step 4: Implement both modules.**
- [ ] **Step 5: Tests pass.**
- [ ] **Step 6: Commit** — `feat: turn a finished count into per-supplier request orders`

---

### Task 7: Finish sends the request to Slack

**Files:**
- Create: `src/stock/slack-request.ts`, `src/stock/slack-request.test.ts`
- Modify: `src/stock/sessions.ts` (finish calls it), `src/api/stock.ts`, `src/api/orders.ts`

**Interfaces:**
- Consumes: `postMessage` from `src/slack/client.ts`; Task 6's `buildRequestOrders`.
- Produces: `composeRequest(order, session)` → string; `sendRequest(db, orderId)` → `{ ok: true; ts } | { ok: false; error }`; `cancelRequest(db, orderId, reason)` posts a reply in the order's thread. Routes `POST /api/stock/sessions/:id/finish` (finishes, builds, sends), `POST /api/orders/:id/request` (resend).

- [ ] **Step 1: Write the failing tests** — the composed message carries supplier, date, counter's name, and one line per item as `name — short (par N, counted M)`; finishing posts one message per supplier and stores each `ts`; a Slack failure leaves the order `draft` with the counts intact and a legible error (**Review Focus 4**); the resend route then succeeds and moves it to `requested`; finishing twice sends nothing the second time (idempotent).
- [ ] **Step 2: Run them and watch them fail** — use the existing `SLACK_TEST_STUB=1` path rather than a live call.
- [ ] **Step 3: Implement the module and wire it into finish.**
- [ ] **Step 4: Implement cancellation** — cancelling a `requested` order posts "Request cancelled — recount in progress" as a thread reply; a `placed` order refuses cancellation.
- [ ] **Step 5: Tests pass.**
- [ ] **Step 6: Commit** — `feat: post stock requests to Slack when a count is finished`

---

### Task 8: Deliveries

**Files:**
- Create: `src/stock/deliveries.ts`, `src/stock/deliveries.test.ts`, `src/api/orders.ts`, `src/api/orders.test.ts`
- Modify: `src/db/schema.ts`, `src/db/postgres.ts`, `src/db/postgres-repository.ts`, `src/build-app.ts`

**Interfaces:**
- Produces: `recordDelivery(db, orderId, { receivedBy, notes, lines })` → `{ ok: true; delivery } | { ok: false; reason: "over-receive" | "not-open"; line? }`; `orderWithTotals(db, orderId)` → lines carrying `requested`, `ordered`, `received`, `outstanding`. Routes `GET /api/orders`, `PATCH /api/orders/:id` (admin: set `ordered`, mark `placed`, cancel), `POST /api/orders/:id/deliveries`.

- [ ] **Step 1: Write the failing tests** — a partial delivery leaves the order `placed` with the right outstanding; a second delivery closing the gap flips it to `received`; receiving more than outstanding is refused and nothing is written (**Review Focus 3**); `PATCH` from an SR Buddy is 403 while `POST …/deliveries` from the same account succeeds (**Review Focus 5**); received and outstanding come out right after a delivery row is deleted directly in the database (proving they are derived).
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Add the `deliveries` and `delivery_lines` migrations** to both backends.
- [ ] **Step 4: Implement the module and the routes**, auditing each delivery and broadcasting `{ type: "stock-order" }`.
- [ ] **Step 5: Tests pass.**
- [ ] **Step 6: Commit** — `feat: record full and partial deliveries against an order`

---

### Task 9: Soiled-linen reports

**Files:**
- Create: `src/stock/soiled-linen.ts`, `src/stock/soiled-linen.test.ts`
- Modify: `src/db/schema.ts`, `src/db/postgres.ts`, `src/db/postgres-repository.ts`, `src/api/orders.ts`

**Interfaces:**
- Produces: `fileReport(db, input)` and `listReports(db)` where `input = { reportedBy, arrivalDate, sheetType, pieces, deliveryReference?, notes? }`, `sheetType` one of `plain | top | single-fitted | single-top`. Routes `POST /api/soiled-linen`, `GET /api/soiled-linen`.

- [ ] **Step 1: Write the failing tests** — a report saves and lists back; `pieces` must be a positive integer; an unknown sheet type is refused; filing a report changes no stock count, no order and no delivery.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Add the `soiled_linen_reports` migration** to both backends.
- [ ] **Step 4: Implement the module and the two routes.**
- [ ] **Step 5: Tests pass.**
- [ ] **Step 6: Commit** — `feat: record sheets that arrived already soiled`

---

### Task 10: Importer for the CanStay catalogue

**Files:**
- Create: `scripts/import-stock-items.ts`, `src/stock/import.ts`, `src/stock/import.test.ts`
- Modify: `package.json` (`"stock:import": "node scripts/import-stock-items.ts"`)

**Interfaces:**
- Consumes: `data/import/canstay-stock-items-2026-12-08.tsv` (`name`, `category`, `par`, `has_photo`) and `data/import/canstay-item-suppliers-2026-12-08.tsv` (`name`, `supplier`, `unit`).
- Produces: `parseItems(tsv, suppliersTsv)` → `{ items: StockItemInput[]; collisions: string[] }`; `importItems(db, parsed)` → `{ created: number; updated: number; collisions: string[] }`.

- [ ] **Step 1: Write the failing tests** — `"100 bundles"` parses to par 100 with `par_unit` `"bundles"`; a blank par becomes `null`; category `Capital Linen` maps to `stocktake_type: "capital_linen"` and every other category to `"stock"`; the 48 supplier rows attach by name and the rest stay null; the two `Double Tape` rows (par 2 and par 4) import as two items and are reported as a collision; running the import twice creates nothing the second time.
- [ ] **Step 2: Run them and watch them fail** — fixtures live beside the test, not the real files.
- [ ] **Step 3: Implement `parseItems` and `importItems`** keyed on name + category + par.
- [ ] **Step 4: Implement the script** — reads both files, prints created/updated/collisions, exits non-zero if a file is missing.
- [ ] **Step 5: Tests pass**, then run the real import locally and check 232 rows landed with 48 suppliers.
- [ ] **Step 6: Commit** — `feat: import the stock catalogue from the exported item files`

---

### Task 11: The counting page

**Files:**
- Create: `public/stock.html`, `public/stock.test.ts`
- Modify: `public/realtime.js` (refetch on `stock-count`, `stock-order`)

- [ ] **Step 1: Write the failing test** (jsdom, following the existing page tests) — with an open session the item list renders par and the saved count; with no session the list is read-only and the start control is shown; the counter's name comes from `/api/me`, not an input.
- [ ] **Step 2: Run it and watch it fail.**
- [ ] **Step 3: Build the page** — session type picker with today's scheduled type marked and an off-schedule count marked as such but never blocked; category filter; search box; per-item count entry saving on change; "Finish and send request" with the shortfall listed above it.
- [ ] **Step 4: Test passes, then look at the page in a browser** at both a desktop and a 375px width.
- [ ] **Step 5: Commit** — `feat: add the stock counting page`

---

### Task 12: The orders page

**Files:**
- Create: `public/orders.html`, `public/orders.test.ts`

- [ ] **Step 1: Write the failing test** — three sections render (requests waiting, placed with expandable lines, completed); a line shows requested, ordered, received and outstanding; the delivery form refuses a quantity above outstanding before it posts; the soiled-linen form sits at the bottom and says it changes nothing else.
- [ ] **Step 2: Run it and watch it fail.**
- [ ] **Step 3: Build the page**, admin-only controls hidden for an SR Buddy.
- [ ] **Step 4: Test passes, then check it in a browser** at both widths.
- [ ] **Step 5: Commit** — `feat: add the orders and deliveries page`

---

### Task 13: Contract tests and documentation

**Files:**
- Create: `spec/stock.test.ts`
- Modify: `docs/technical-overview.md`, `docs/README.md`, `README.md`

- [ ] **Step 1: Write the contract tests** against a running app: sign in as admin, grant a cleaner the tool, sign in as that cleaner, count, finish, assert one Slack stub call per supplier, record a partial delivery, assert outstanding, assert a non-grant account gets 403 on every stock route (**Review Focus 5**), and assert a WebSocket client receives `stock-count` and `stock-order`.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Fix whatever they catch** — no new behaviour belongs here.
- [ ] **Step 4: Document the tool** — a paragraph in the technical overview (tool hub, SR Buddy grants, the count → request → delivery loop), a row in `docs/README.md`, and two sentences in the user-facing `README.md`.
- [ ] **Step 5: `pnpm check` and `pnpm check:postgres` both green.**
- [ ] **Step 6: Commit** — `test: cover the stocktake and delivery contracts`

---

### Task 14: Assistant read tools

**Files:**
- Modify: `src/assistant/tools/reads.ts`, `src/assistant/tools/schemas.ts`, `src/assistant/tools/index.ts`, `src/assistant/tools.test.ts`, `src/assistant/prompt.ts`

**Interfaces:**
- Consumes: Task 6's `shortfallFor`, Task 8's `orderWithTotals`.
- Produces: tools `get_low_stock` (items below par in the latest finished session of each type) and `get_open_orders` (orders in `requested` or `placed`, with outstanding lines). Read-only; no propose/confirm path.

- [ ] **Step 1: Write the failing tests** — both tools return the same numbers as the pages for the same data; an account without the tool grant gets the tool's refusal text instead of data; neither tool can write.
- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Implement both tools** and add one sentence each to the system prompt's tool list.
- [ ] **Step 4: Tests pass.**
- [ ] **Step 5: Commit** — `feat: let the assistant answer stock questions`

---

## Self-review notes

- Spec coverage: hub and registry (1–3), SR Buddy access (1, 2), catalogue and par (4), sessions and counts (5), schedule shown not enforced (11), shortfall and per-supplier orders (6), send on finish and cancellation (7), partial deliveries (8), soiled linen (9), importer and its edge cases (10), assistant read tools (14).
- Derived received/outstanding is asserted directly in Task 8, Step 1.
- Names used across tasks: `StockItem`, `shortfallFor`, `buildRequestOrders`, `sendRequest`, `recordDelivery`, `requireTool`. Each is defined once, in the task that creates it.
