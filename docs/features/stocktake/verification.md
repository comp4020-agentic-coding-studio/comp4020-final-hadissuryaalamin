# Stocktake: baseline verification record

**Status:** Baseline recorded for task T01; final verification recorded for T32
**Date:** 12 December 2026 (baseline), 13 December 2026 (final)
**Host:** Windows 11 Home, `cmd.exe`
**Branch:** `feat/stocktake`
**Worktree:** `.claude/worktrees/epic-stocktake`

This file records the toolchain versions found on this machine and the real result of each command. No command was retried with a different configuration, and no result is reported as passing unless it exited 0. Results are copied as the commands printed them.

## 1. Versions

| Tool | Version found | Source of truth |
| --- | --- | --- |
| Node | `v24.14.1` | `node --version` |
| pnpm | `11.9.0` | `pnpm --version` through the Corepack shim |
| Docker client | `Docker version 29.9.3, build 5457199` | `docker --version` |
| Docker server | `29.9.3` | `docker info --format "{{.ServerVersion}}"` |
| PostgreSQL | `PostgreSQL 17.10 (Debian 17.10-1.pgdg13+1); disposable tmpfs database, loopback-only` | printed by `pnpm check:postgres` |

Repository pins: [mise.toml](../../../mise.toml) declares `node = "24.21.0"` and `pnpm = "11.9.0"`. [package.json](../../../package.json) declares `"packageManager": "pnpm@11.9.0"`, `engines.node` `24.x` and `engines.pnpm` `>=11` (plan §3).

### Version findings

- Node on this machine is `v24.14.1`, not the `24.21.0` that `mise.toml` pins. It satisfies `engines.node` `24.x`. The baseline commands below ran on `v24.14.1`.
- Docker Desktop was running: the client reported `29.9.3` and the daemon reported server version `29.9.3`.
- `pnpm` is not on `PATH` directly on this machine. Every command below was invoked as `node "C:\Program Files\nodejs\node_modules\corepack\dist\corepack.js" pnpm <script>`, which resolves to `11.9.0` as `packageManager` requires. The printer shown in each result is the `$ <script>` line pnpm echoes.

## 2. Command results

Commands are the ones in [plan.md](plan.md) §7, run from the repository root.

| Label | Command | Exit code | Result |
| --- | --- | --- | --- |
| **V1** | `pnpm typecheck` | 0 | Pass. `$ tsc --noEmit`, no diagnostics |
| **V2** | `pnpm test:unit` | 0 | Pass. 61 test files, 502 tests, 0 failed |
| **V3** | `pnpm check:postgres` | 0 | Pass. 43 database tests and 17 running-server contracts, 0 failed |
| **V4** | `pnpm eval --mode replay` | 0 | Pass. `replay: 28/28 messages across 22 scenarios passed` |
| **V5** | `pnpm eval:stage3` | 0 | Pass. All eight groups full, `Exact replies: 36/36. Paid API calls: 0.` |
| **V7** | `git diff --check` | 0 | Pass. No whitespace or conflict-marker output |

V6 (`pnpm test:stocktake-ui`) is not part of T01. It does not exist yet; plan §7 says T31a creates it.

### V1 — `pnpm typecheck`

```text
$ tsc --noEmit
```

Exit code 0. No diagnostics.

### V2 — `pnpm test:unit`

```text
$ vitest run --config vitest.unit.config.ts
 Test Files  61 passed (61)
      Tests  502 passed (502)
   Duration  12.61s
```

Exit code 0.

### V3 — `pnpm check:postgres`

```text
$ node scripts/test-postgres.ts
PostgreSQL 17.10 (Debian 17.10-1.pgdg13+1); disposable tmpfs database, loopback-only

 integration/postgres/migration.test.ts (43 tests)
 Test Files  1 passed (1)
      Tests  43 passed (43)
   Duration  37.85s

 spec/slack.test.ts (4 tests)
 spec/assistant.test.ts (4 tests)
 spec/http.test.ts (4 tests)
 spec/realtime.test.ts (5 tests)
 Test Files  4 passed (4)
      Tests  17 passed (17)
   Duration  2.40s
```

Exit code 0. Both phases ran: the disposable PostgreSQL database suite, then the running-server HTTP, WebSocket, Assistant and Slack contracts. Reports were written to `data/postgres-tests/4cc16d16-80e2-4267-aab5-2765656551d4/results.json` and `data/postgres-tests/4cc16d16-80e2-4267-aab5-2765656551d4/http-results.json`.

The suite asserted the current 18-table schema. That assertion is expected to change in T02a, which replaces it with an explicit table list (plan T02a). This baseline records the pre-T02a state.

### V4 — `pnpm eval --mode replay`

```text
$ node evals/run_evals.ts "--mode" "replay"
replay: 28/28 messages across 22 scenarios passed
Scripted protocol replay; NOT model accuracy or model latency
Report: data/evals/latest-replay.json
```

Exit code 0.

### V5 — `pnpm eval:stage3`

```text
$ node evals/stage3/run_evals.ts
legacy database: 7/7
legacy claims: 14/14
legacy manual: 4/4
legacy refusal: 11/11
langgraph database: 7/7
langgraph claims: 14/14
langgraph manual: 4/4
langgraph refusal: 11/11
Exact replies: 36/36. Paid API calls: 0.
Scripted model choices/answers with real PostgreSQL, business tools and CPU retrieval. NOT live accuracy, refusal capability, inference latency or token efficiency.
Report: data/evals/stage3/evaluation-41195bf8-024b-40c6-a275-6b2ec59c334a.json
```

Exit code 0.

### V7 — `git diff --check`

```text
(no output)
```

Exit code 0. No trailing whitespace, no conflict markers.

## 3. Baseline interpretation

- The repository was green on every listed command before any Stocktake implementation started. T02a onward can therefore treat any later failure as new.
- These results cover the existing application only. No Stocktake route, table or test exists yet, so nothing here verifies Stocktake behavior.
- V2 ran 502 tests and V3 ran 60, but neither includes the Stocktake suites that T02a to T20 add.
- V3 needs Docker Desktop running. It was, reported above. `pnpm test` alone expects a running application and was not used (plan §7).
- Two artifacts of this run are outside Git: `data/evals/**` and `data/postgres-tests/**` are new report files written by the commands themselves.

## 4. Final verification (T32)

Recorded on 13 December 2026 from the repository root, after T01–T31b. Every
command below exited 0. Results are copied as the commands printed them.

| Label | Command | Exit code | Result |
| --- | --- | --- | --- |
| **V1** | `pnpm typecheck` | 0 | Pass. `$ tsc --noEmit`, no diagnostics |
| **V2** | `pnpm test:unit` | 0 | Pass. 87 test files, 837 tests, 0 failed |
| **V3** | `pnpm check:postgres` | 0 | Pass. 17 database files/267 tests and 7 running-server files/49 tests, 0 failed |
| **V4** | `pnpm eval --mode replay` | 0 | Pass. `replay: 28/28 messages across 22 scenarios passed` |
| **V5** | `pnpm eval:stage3` | 0 | Pass. All eight groups full, `Exact replies: 36/36. Paid API calls: 0.` |
| **V6** | `pnpm test:stocktake-ui` | 0 | Pass. 16 passed, 16 desktop tests skipped by the config, 57.8s |
| **V7** | `git diff --check` | 0 | Pass. No whitespace or conflict-marker output |

### V2 — `pnpm test:unit`

```text
$ vitest run --config vitest.unit.config.ts
 Test Files  87 passed (87)
      Tests  837 passed (837)
   Duration  29.17s
```

### V3 — `pnpm check:postgres`

```text
$ node scripts/test-postgres.ts
PostgreSQL 17.10 (Debian 17.10-1.pgdg13+1); disposable tmpfs database, loopback-only

 Test Files  17 passed (17)
      Tests  267 passed (267)
   Duration  138.86s

 Test Files  7 passed (7)
      Tests  49 passed (49)
   Duration  10.03s
```

Both phases ran: the disposable PostgreSQL database suite, then the
running-server HTTP, WebSocket, Assistant, Slack and Stocktake contracts.
Reports were written under ignored `data/postgres-tests/`.

### V4 — `pnpm eval --mode replay`

```text
$ node evals/run_evals.ts "--mode" "replay"
replay: 28/28 messages across 22 scenarios passed
Scripted protocol replay; NOT model accuracy or model latency
```

### V5 — `pnpm eval:stage3`

```text
$ node evals/stage3/run_evals.ts
legacy database: 7/7
legacy claims: 14/14
legacy manual: 4/4
legacy refusal: 11/11
langgraph database: 7/7
langgraph claims: 14/14
langgraph manual: 4/4
langgraph refusal: 11/11
Exact replies: 36/36. Paid API calls: 0.
```

### V6 — `pnpm test:stocktake-ui`

```text
$ node scripts/test-stocktake-ui.ts
Running 32 tests using 1 worker
  16 skipped
  16 passed (57.8s)
```

The runner started disposable loopback PostgreSQL, applied the migrations,
seeded synthetic data, served the real `buildApp` with in-memory image storage,
and refused a hosted target. The 16 desktop tests are skipped by the config;
the 16 phone tests passed. Screenshots were saved under ignored
`data/stocktake-ui/screenshots/` for the owner. Visual comparison with the
mockups is skipped by the owner's decision.

### V7 — `git diff --check`

```text
(no output)
```

Exit code 0. No trailing whitespace, no conflict markers.

### Final interpretation

- Every plan §7 command passed on the final tree.
- The visual check (stage 5) was skipped by the owner. No screenshot was
  compared with a mockup.
- The private import dry run, the real import totals and the Preview scheduler
  proof remain release evidence. They are not part of this repository.
- Q1 and Q2 in PRD §16 still need owner answers before launch. ST-34 and ST-40
  are recorded as accepted boundaries and follow-ups in
  [release.md](release.md) §10.

## Open points

1. **Node patch level.** `mise.toml` pins `24.21.0`; this machine ran `v24.14.1`. Either install the pinned version or confirm `24.x` is acceptable for baselines. No failure was caused by the difference.
2. **pnpm invocation.** `pnpm` works only through Corepack on this machine. No `pnpm` shim was committed; commands must use the Corepack path above or `pnpm` must be put on `PATH`.
3. **V6 not run.** `pnpm test:stocktake-ui` does not exist until T31a. It cannot be recorded as a baseline.
4. **Table-count assertion.** V3 passes against the current schema. T02a changes that assertion, so the T02a run must be compared with this record, not with the raw count of 43 tests.
5. **Generated reports.** `data/evals/` and `data/postgres-tests/` now hold report files from this run. They are gitignored; confirm nothing from them is committed.


## 4. Final post-review and Stage 5 verification (14 December 2026, `fc135d0`)

After closing all Stage 6 review findings (`R-001`–`R-013` on `981917b`, plus `R-014`–`R-015` on `fc135d0`), completing Stage 5 visual polish (`4b7128a..fc135d0`), and completing the owner's mobile and desktop live check (`--serve --lan`), the full local verification suite passed on `fc135d0`:

| Label | Command | Exit code | Result |
| --- | --- | --- | --- |
| **V1** | `pnpm typecheck` | 0 | Pass. `$ tsc --noEmit`, no diagnostics |
| **V2** | `pnpm test:unit` | 0 | Pass. 87 test files, 854 tests, 0 failed |
| **V3** | `pnpm check:postgres` | 0 | Pass. 17 PostgreSQL integration files (268 tests) and 7 running-server contract files (50 tests), 0 failed |
| **V4** | `pnpm eval --mode replay` | 0 | Pass. Exit code 0 |
| **V5** | `pnpm eval:stage3` | 0 | Pass (carried from `53a1508`: 36/36 exact replies, 0 paid API calls; zero Assistant/retrieval files changed since `53a1508`) |
| **V6** | `pnpm test:stocktake-ui` | 0 | Pass. 19 passed, 0 skipped, 0 failed (390×844 and 1440×900, weekday-independent, >= 44 px touch targets) |
| **V7** | `git diff --check` | 0 | Pass. Clean working tree, no whitespace or conflict-marker output |

Stage 6 final review verdict by `@reviewer` (Carbon) on `fc135d0`: **VERDICT: PASS** (all 15 issues `R-001`–`R-015` verified `closed`).
