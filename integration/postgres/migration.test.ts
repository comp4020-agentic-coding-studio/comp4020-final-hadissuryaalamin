import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createEvalFixture } from "../../evals/fixtures.ts";
import { createConnection } from "../../src/db/connection.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import { PostgresRepository } from "../../src/db/postgres-repository.ts";
import { getLeaderboard, getMyStatus } from "../../src/cleaners/index.ts";
import { getPropertiesList } from "../../src/properties/index.ts";
import { getReviewsSummary } from "../../src/reviews/index.ts";
import { getUsageSummary } from "../../src/assistant/usage.ts";
import { hashPassword } from "../../src/auth/password.ts";
import { createSqliteBackup } from "../../scripts/sqlite-backup.ts";
import { importSqliteToPostgres, IMPORT_TABLES } from "../../scripts/import-sqlite-postgres.ts";
import { runTool } from "../../src/assistant/tools.ts";
import { clearProposal, getProposal, setProposal, withProposal } from "../../src/assistant/proposals.ts";
import { SlackJobs } from "../../src/slack/jobs.ts";
import { runSlackWorker } from "../../src/slack/worker.ts";
import { verifyPassword } from "../../src/auth/password.ts";
import { runAssistant } from "../../src/assistant/client.ts";
import { startReplayServer } from "../../evals/replay.ts";
import { GOLDEN_SET } from "../../evals/golden.ts";
import { runEvals } from "../../evals/run_evals.ts";
import { ingestManifest } from "../../scripts/ingest-documents.ts";
import { ingestDocument } from "../../src/rag/documents.ts";
import { chunkDocument, embed, EMBEDDING_ID, EMBEDDING_REVISION } from "../../src/rag/embeddings.ts";
import { MAX_CHUNKS, MIN_SIMILARITY, searchManuals } from "../../src/rag/search.ts";
import { RETRIEVAL_CASES, SOP_DOCUMENTS } from "../../evals/stage1/cases.ts";
import { CALIBRATION_CONTROLS, INDONESIAN_RETRIEVAL_CASES } from "../../evals/stage1/multilingual.ts";
import { MIN_RELEVANCE_LOGIT, RELEVANCE_ID } from "../../src/rag/relevance.ts";
import { createHash, randomUUID } from "node:crypto";
import { createItem, listItems, updateItem } from "../../src/stock/catalogue.ts";
import { finishSession, finishSessionAndRequest, openSession, saveCount, startSession } from "../../src/stock/sessions.ts";
import { buildRequestOrders, editOrder, orderLines } from "../../src/stock/orders.ts";
import { orderWithTotals, recordDelivery } from "../../src/stock/deliveries.ts";
import { fileReport, listReports } from "../../src/stock/soiled-linen.ts";
import { importItems, parseItems } from "../../src/stock/import.ts";

let owner: PostgresDatabase;
let runtime: PostgresDatabase;
let peer: PostgresDatabase;
let repo: PostgresRepository;
let second: PostgresRepository;
let directory: string;
let source: string;
let manifest: string;
let fixture: Database.Database;
let runtimeConnection: string;
const password = "postgres-fixture-only-password";

beforeAll(async () => {
  process.env.SESSION_SECRET = "postgres-state-fixture-only";
  const url = process.env.POSTGRES_TEST_URL;
  if (!url) throw new Error("Run pnpm check:postgres to provision an isolated test database");
  const target = new URL(url);
  if (target.hostname !== "127.0.0.1" || target.pathname !== "/staycrew_test") {
    throw new Error("PostgreSQL checks require the dedicated loopback staycrew_test database");
  }
  owner = new PostgresDatabase(url);
  await owner.query("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE staycrew_probe NOLOGIN");
  for (const file of readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort()) {
    if (file === "20261208090000_tool_access.sql") {
      // Give the API roles default grants so this fixture exercises the migrations' revokes.
      await owner.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA staycrew GRANT ALL ON TABLES TO anon, authenticated, service_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA staycrew GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;`);
    }
    await owner.transaction(async (client) => { await client.query(readFileSync(join("supabase/migrations", file), "utf8")); });
  }
  await owner.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA staycrew REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA staycrew REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;`);
  const runtimePassword = randomBytes(24).toString("hex");
  await owner.query(`CREATE ROLE staycrew_test_runtime LOGIN PASSWORD '${runtimePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; GRANT staycrew_backend TO staycrew_test_runtime`);
  const runtimeUrl = new URL(url);
  runtimeUrl.username = "staycrew_test_runtime";
  runtimeUrl.password = runtimePassword;
  runtimeConnection = runtimeUrl.toString();
  runtime = new PostgresDatabase(runtimeUrl.toString());
  peer = new PostgresDatabase(runtimeUrl.toString());
  repo = new PostgresRepository(runtime);
  second = new PostgresRepository(peer);
  await Promise.all([runtime.query("SELECT 1"), peer.query("SELECT 1")]);
  directory = mkdtempSync(join(tmpdir(), "staycrew-pg-fixture-"));
  fixture = createEvalFixture();
  fixture.prepare("UPDATE users SET password_hash = ? WHERE id = 1").run(await hashPassword(password));
  fixture.prepare("UPDATE sqlite_sequence SET seq = 42 WHERE name = 'users'").run();
  fixture.prepare("INSERT INTO assistant_usage (user_id, input_tokens, output_tokens, created_at) VALUES (1, 10, 2, '2026-11-01T00:00:00.000Z')").run();
  const live = join(directory, "fixture.db");
  await fixture.backup(live);
  const backup = await createSqliteBackup({ source: live, output: join(directory, "snapshot.db"), sourceLabel: "synthetic-postgres-fixture" });
  source = backup.output;
  manifest = backup.manifestPath;
});

beforeEach(async () => {
  for (const id of [1, 2, 3, 4]) await clearProposal(runtime, id);
  await owner.query("TRUNCATE staycrew.slack_jobs, staycrew.doc_chunks, staycrew.stock_items, staycrew.stocktake_sessions CASCADE");
  await owner.query(`TRUNCATE ${IMPORT_TABLES.map((table) => `staycrew.${table.name}`).join(", ")} RESTART IDENTITY CASCADE`);
  await importSqliteToPostgres({ source, manifest, target: owner });
});

afterAll(async () => {
  fixture?.close();
  await Promise.all([owner?.close(), runtime?.close(), peer?.close()]);
  if (directory) {
    const target = resolve(directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("staycrew-pg-fixture-")) throw new Error("Invalid fixture cleanup path");
    rmSync(target, { recursive: true, force: true });
  }
});

describe("PostgreSQL migration and read parity", () => {
  it("preserves all six tables and the source checksum", async () => {
    const verification = JSON.parse(readFileSync(manifest, "utf8"));
    for (const table of IMPORT_TABLES) {
      const count = (await owner.query(`SELECT count(*) AS count FROM staycrew.${table.name}`)).rows[0].count;
      expect(count).toBe(verification.counts[table.name]);
    }
  });
  it("matches SQLite status, scores, active periods, ranking, owners and summaries", async () => {
    expect(await repo.getMyStatus(2)).toEqual(getMyStatus(fixture, 2));
    expect(await repo.getMyStatus(3)).toEqual(getMyStatus(fixture, 3));
    expect(await repo.getMyStatus(4)).toEqual(getMyStatus(fixture, 4));
    expect(await repo.getMyStatus(1)).toBeUndefined();
    expect(await repo.getLeaderboard()).toEqual(getLeaderboard(fixture));
    expect(await repo.getProperties()).toEqual(getPropertiesList(fixture));
    expect(await repo.getReviewsSummary()).toEqual(getReviewsSummary(fixture));
    expect(await repo.getUsageSummary()).toEqual(getUsageSummary(fixture));
  });
  it("authenticates an imported hash without exposing it in the result", async () => {
    expect(await repo.authenticate("admin", password)).toEqual({ user_id: 1, username: "admin", role: "admin" });
    expect(await repo.authenticate("admin", "wrong-password")).toBeUndefined();
    expect(await repo.authenticate("admin' OR 1=1 --", password)).toBeUndefined();
  });
  it("keeps the original JavaScript review-summary rounding at half-cent boundaries", async () => {
    const edge = createEvalFixture();
    try {
      edge.exec("DELETE FROM reviews");
      const insert = edge.prepare("INSERT INTO reviews (cleaner_id, stars, period) VALUES (2, ?, '2026-11')");
      for (let i = 0; i < 200; i++) insert.run(i === 0 ? 2 : 1);
      await owner.query("DELETE FROM staycrew.reviews");
      await owner.query("INSERT INTO staycrew.reviews (cleaner_id, stars, period) SELECT 2, CASE WHEN i = 1 THEN 2 ELSE 1 END, '2026-11' FROM generate_series(1, 200) i");
      expect(await repo.getReviewsSummary()).toEqual(getReviewsSummary(edge));
    } finally { edge.close(); }
  });
  it("preserves deleted-ID high-water marks and normal sequence insertion", async () => {
    const account = await repo.createCleaner("fresh", password);
    expect(account.user_id).toBe(43);
    expect((await repo.getMyStatus(account.user_id))?.rank).toBe("normal");
    expect((await repo.createProperty("New", "Example Street")).id).toBe(5);
  });
  it("refuses a repeated import without modifying existing rows", async () => {
    await expect(importSqliteToPostgres({ source, manifest, target: owner })).rejects.toThrow("must be empty");
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.users")).rows[0].count).toBe(4);
  });
  it("rolls back earlier inserts when a later source row violates PostgreSQL constraints", async () => {
    const invalid = createEvalFixture();
    const badSource = join(directory, "bad-source.db");
    try {
      invalid.prepare("UPDATE reviews SET period = '2026-99' WHERE id = 1").run();
      await invalid.backup(badSource);
    } finally { invalid.close(); }
    const backup = await createSqliteBackup({ source: badSource, output: join(directory, "bad-snapshot.db"), sourceLabel: "invalid-synthetic-fixture" });
    await owner.query(`TRUNCATE ${IMPORT_TABLES.map((table) => `staycrew.${table.name}`).join(", ")} RESTART IDENTITY CASCADE`);
    await expect(importSqliteToPostgres({ source: backup.output, manifest: backup.manifestPath, target: owner })).rejects.toMatchObject({ code: "23514" });
    for (const table of IMPORT_TABLES) expect((await owner.query(`SELECT count(*) AS count FROM staycrew.${table.name}`)).rows[0].count).toBe(0);
  });
  it("imports an empty snapshot and initializes identity sequences at one", async () => {
    const emptySource = join(directory, "empty-source.db");
    const empty = createConnection(emptySource); empty.close();
    const backup = await createSqliteBackup({ source: emptySource, output: join(directory, "empty-snapshot.db"), sourceLabel: "empty-fixture" });
    await owner.query(`TRUNCATE ${IMPORT_TABLES.map((table) => `staycrew.${table.name}`).join(", ")} RESTART IDENTITY CASCADE`);
    await importSqliteToPostgres({ source: backup.output, manifest: backup.manifestPath, target: owner });
    expect((await repo.createCleaner("first", password)).user_id).toBe(1);
    expect(await repo.getReviewsSummary()).toEqual({ period: null, total_reviews: 0, cleaners_reviewed: 0, average_stars: null });
  });
});

describe("PostgreSQL stocktake", () => {
  it("imports each catalogue key once even when two pools import concurrently", async () => {
    const parsed = parseItems("name\tcategory\tpar\thas_photo\nSheet\tCapital Linen\t100 bundles\tyes\n", "name\tsupplier\tunit\nSheet\tLocal\t1 bundle\n");
    const results = await Promise.all([importItems(runtime, parsed), importItems(peer, parsed)]);
    expect(results.map((result) => result.created).sort()).toEqual([0, 1]);
    const [item] = await listItems(runtime);
    expect(item).toMatchObject({ par: 100, par_unit: "bundles", supplier: "Local" });
    await updateItem(peer, item!.id, { name: "Renamed sheet", par: 90, supplier: "Edited supplier" });
    expect(await importItems(runtime, parsed)).toMatchObject({ created: 0, updated: 0 });
    expect(await listItems(peer)).toEqual([expect.objectContaining({ id: item!.id, name: "Renamed sheet", par: 90, supplier: "Edited supplier" })]);
  });
  it("round-trips a standalone soiled-linen report across pools", async () => {
    const result = await fileReport(runtime, { reportedBy: 2, arrivalDate: "2026-12-08", sheetType: "single-fitted", pieces: 4, notes: "Marked on arrival" });
    expect(result).toMatchObject({ arrival_date: "2026-12-08", reported_by: 2, pieces: 4, delivery_reference: null });
    expect(await listReports(peer)).toEqual([result]);
  });
  it("sends once when finishing concurrently, then refuses concurrent over-receiving", async () => {
    vi.stubEnv("SLACK_TEST_STUB", "1");
    vi.stubEnv("SLACK_CHANNEL_ID", "CSTOCKTEST");
    try {
      const { session } = await startSession(runtime, { type: "stock", userId: 1 });
      await createItem(runtime, { name: "Mop", category: "Cleaning", par: 6 });
      const finished = await Promise.all([finishSessionAndRequest(runtime, session.id, 1), finishSessionAndRequest(peer, session.id, 2)]);
      expect(finished.filter((result) => result?.newlyFinished)).toHaveLength(1);
      expect(finished.flatMap((result) => result?.requests ?? [])).toEqual([expect.objectContaining({ ok: true })]);
      const order = finished.find((result) => result?.newlyFinished)!.orders[0]!;
      const [line] = await orderLines(runtime, order.id);
      expect(await editOrder(runtime, order.id, { lines: [{ order_line_id: line!.id, ordered: 6 }], place: true, userId: 1 })).toEqual({ ok: true });
      const input = { receivedBy: 2, lines: [{ order_line_id: line!.id, quantity: 4 }] };
      const results = await Promise.all([recordDelivery(runtime, order.id, input), recordDelivery(peer, order.id, input)]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.find((result) => !result.ok)).toMatchObject({ reason: "over-receive", line: { outstanding: 2 } });
      expect(await orderWithTotals(runtime, order.id)).toMatchObject({ status: "placed", received: 4, outstanding: 2 });
      expect(await recordDelivery(runtime, order.id, { receivedBy: 2, lines: [{ order_line_id: line!.id, quantity: 2 }] })).toMatchObject({ ok: true });
      expect(await orderWithTotals(peer, order.id)).toMatchObject({ status: "received", received: 6, outstanding: 0 });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("creates one draft per supplier when two pools finish the same session concurrently", async () => {
    vi.stubEnv("SLACK_CHANNEL_ID", "");
    try {
      const { session } = await startSession(runtime, { type: "stock", userId: 1 });
      const item = await createItem(runtime, { name: "Foam", category: "Cleaning", par: 40, supplier: "Local" });
      await createItem(runtime, { name: "Mop", category: "Cleaning", par: 6 });
      await createItem(runtime, { name: "No par", category: "Cleaning" });
      await saveCount(runtime, session.id, item.id, 38);

      const results = await Promise.all([finishSessionAndRequest(runtime, session.id, 1), finishSessionAndRequest(peer, session.id, 2)]);
      expect(results.map((result) => result?.newlyFinished).sort()).toEqual([false, true]);
      const orders = await buildRequestOrders(peer, session.id);
      expect(orders).toHaveLength(2);
      expect(orders).toEqual(expect.arrayContaining([
        expect.objectContaining({ status: "draft", supplier: "Local" }),
        expect.objectContaining({ status: "draft", supplier: "Unassigned" }),
      ]));
      expect(results.map((result) => result?.orders)).toEqual([orders, orders]);
      const local = orders.find((order) => order.supplier === "Local")!;
      expect(await orderLines(peer, local.id)).toEqual([expect.objectContaining({ item_name: "Foam", requested: 2, counted: 38 })]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("stores the catalogue par ceiling and can clear a Capital Linen par", async () => {
    const item = await createItem(runtime, { name: "Bath towel", category: "Capital Linen", par: 1_000_000, par_unit: "bundles" });
    expect(await listItems(runtime, { type: "capital_linen" })).toEqual([item]);
    await expect(runtime.query("UPDATE staycrew.stock_items SET par = 1000001 WHERE id = $1", [item.id])).rejects.toMatchObject({ code: "23514" });
    expect(await updateItem(runtime, item.id, { par: null })).toMatchObject({ par: null, par_unit: "bundles" });
  });

  it("returns the winning session under concurrent starts and serializes corrections with finishing", async () => {
    const starts = await Promise.all([
      startSession(runtime, { type: "stock", userId: 1 }),
      startSession(peer, { type: "stock", userId: 2 }),
    ]);
    expect(starts.filter(({ ok }) => ok)).toHaveLength(1);
    const session = starts[0].session;
    expect(starts[1].session).toEqual(session);
    expect(await startSession(peer, { type: "capital_linen", userId: 2 })).toMatchObject({ ok: true });

    const item = await createItem(runtime, { name: "Foam handwash", category: "Consumables" });
    expect(await saveCount(runtime, session.id, item.id, 3)).toMatchObject({ ok: true });
    expect((await openSession(peer, "stock"))?.counts).toEqual([expect.objectContaining({ item_id: item.id, quantity: 3 })]);
    const [finish, correction] = await Promise.all([
      finishSession(runtime, session.id),
      saveCount(peer, session.id, item.id, 5),
    ]);
    expect(finish).toMatchObject({ status: "finished" });
    if (!correction.ok) expect(correction.reason).toBe("finished");
    expect((await runtime.query("SELECT quantity FROM staycrew.stock_counts WHERE session_id = $1", [session.id])).rows)
      .toEqual([{ quantity: correction.ok ? 5 : 3 }]);
    expect(await saveCount(peer, session.id, item.id, 6)).toEqual({ ok: false, reason: "finished" });
    expect(await openSession(runtime, "stock")).toBeUndefined();
  });
});

describe("Stage 1 property documents (real CPU embeddings and pgvector)", () => {
  it("grounds an unscored cleaner in three active-period reviews", async () => {
    const status = await runTool("get_my_status", { db: runtime, userId: 4, role: "cleaner" });
    expect(status).toMatchObject({ score: null, active_review_count: 3, rank: "normal", picks: [], slots_remaining: 0 });
    const board = await runTool("get_leaderboard", { db: runtime, userId: 1, role: "admin" }) as { username: string; active_review_count: number }[];
    expect(board.find((row) => row.username === "alice")?.active_review_count).toBe(5);
    expect(board.find((row) => row.username === "carol")?.active_review_count).toBe(3);
  });

  it("measures retrieval hits and denials on the separate Stage 1 set", async () => {
    const started = performance.now();
    const ingested = await ingestManifest(owner, resolve("knowledge/cleaner-sops/manifest.json"));
    const ingestionMs = Math.round(performance.now() - started);
    expect(ingested).toBeGreaterThan(4);
    const results = [];
    const cases = [
      ...RETRIEVAL_CASES.map((test) => ({ ...test, language: "en" })),
      ...INDONESIAN_RETRIEVAL_CASES.map((test) => ({ ...test, language: "id" })),
      ...CALIBRATION_CONTROLS.map((query, index) => ({ id: `calibration-${index}`, userId: 2,
        role: "cleaner" as const, query, status: "no_matches", language: index < 3 ? "en" : "id" })),
    ];
    for (const test of cases) {
      const before = performance.now();
      const result = await searchManuals({ db: runtime, userId: test.userId, role: test.role },
        { query: test.query, ...("propertyId" in test ? { property_id: test.propertyId } : {}) });
      const passed = "source" in test
        ? result.status === "ok" && result.chunks.some((chunk) => chunk.source === test.source && chunk.chunk_text.includes(test.fact))
        : result.status === test.status && result.chunks.length === 0;
      results.push({ id: test.id, language: test.language, kind: "source" in test ? "retrieval" : "control", passed, status: result.status,
        latencyMs: Math.round(performance.now() - before),
        matches: result.chunks.map((chunk) => ({ source: chunk.source, chunk_index: chunk.chunk_index, similarity: chunk.similarity, relevance: chunk.relevance })) });
      expect(result.chunks.every((chunk) => chunk.property_id === ("propertyId" in test ? test.propertyId : null)
        && chunk.scope === ("propertyId" in test ? "property" : "general") && chunk.fictional)).toBe(true);
      expect(result.chunks.length).toBeLessThanOrEqual(MAX_CHUNKS);
    }
    const documents = SOP_DOCUMENTS.map((document) => document.file);
    const report = {
      generatedAt: new Date().toISOString(), mode: "real-cpu-retrieval", database: "isolated-local-pgvector", synthetic: true,
      corpus: "general-cleaner-sop-drafts-v1", scope: "general", languages: ["en", "id"], sourceDocuments: documents.length,
      embeddingModel: EMBEDDING_ID, revision: EMBEDDING_REVISION,
      relevanceModel: RELEVANCE_ID, minRelevanceLogit: MIN_RELEVANCE_LOGIT,
      pgvector: (await owner.query("SELECT extversion FROM pg_extension WHERE extname = 'vector'")).rows[0].extversion,
      maxChunks: MAX_CHUNKS, minSimilarity: MIN_SIMILARITY, chunks: ingested, ingestionMs,
      documentHashes: Object.fromEntries(documents.map((file) => [file, createHash("sha256").update(readFileSync(resolve("knowledge/cleaner-sops", file))).digest("hex")])),
      retrievalHits: results.filter((row) => row.kind === "retrieval" && row.passed).length,
      retrievalQuestions: results.filter((row) => row.kind === "retrieval").length,
      passed: results.filter((row) => row.passed).length, total: results.length,
      answerModelEvaluated: false, paidApiCalls: 0, results,
    };
    mkdirSync("data/evals", { recursive: true });
    const reportPath = resolve(`data/evals/stage1-retrieval-${randomUUID()}.json`);
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    // Keep one local learning artifact with the rebuilt vectors; never export Production data.
    const rebuilt = (await owner.query(`SELECT source, fictional, document_hash, chunk_index,
      chunk_text, embedding_model, embedding::text FROM staycrew.doc_chunks WHERE property_id IS NULL ORDER BY id`)).rows;
    const artifactPath = resolve(`data/evals/sop-embeddings-${randomUUID()}.json`);
    writeFileSync(artifactPath, JSON.stringify({ model: EMBEDDING_ID, scope: "general", synthetic: true,
      chunks: rebuilt.map((row) => ({ ...row, embedding: JSON.parse(row.embedding) })) }, null, 2) + "\n");
    console.log(`Rebuilt SOP embeddings: ${artifactPath}`);
    console.log(`Stage 1 retrieval report: ${reportPath}`);
    expect(results.filter((row) => !row.passed)).toEqual([]);
  }, 120_000);

  it("atomically replaces a source, retains provenance, and denies runtime document writes", async () => {
    const document = { scope: "property" as const, propertyId: 1, source: "Replacement fixture", fictional: true, text: "Fictional example. The spare linen is in a silver box." };
    await ingestDocument(owner, document);
    await ingestDocument(owner, document);
    const rows = (await owner.query("SELECT * FROM staycrew.doc_chunks WHERE property_id = 1")).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: document.source, fictional: true, chunk_index: 0, embedding_model: EMBEDDING_ID, document_hash: createHash("sha256").update(document.text).digest("hex") });
    await expect(ingestDocument(runtime, document)).rejects.toMatchObject({ code: "42501" });
    await expect(runtime.query("DELETE FROM staycrew.doc_chunks")).rejects.toMatchObject({ code: "42501" });
    // Force an insertion failure after DELETE to verify the old source survives rollback.
    await owner.query(`ALTER TABLE staycrew.doc_chunks ADD CONSTRAINT fixture_reject CHECK (chunk_text NOT LIKE '%REJECT%')`);
    try {
      await expect(ingestDocument(owner, { ...document, text: "Fictional example REJECT." })).rejects.toMatchObject({ code: "23514" });
      expect((await owner.query("SELECT chunk_text FROM staycrew.doc_chunks")).rows).toEqual([{ chunk_text: document.text }]);
    } finally { await owner.query("ALTER TABLE staycrew.doc_chunks DROP CONSTRAINT fixture_reject"); }
  }, 30_000);

  it("revokes access on release and ignores a forged model role", async () => {
    await ingestDocument(owner, { scope: "general", source: "General scope fixture", fictional: true,
      text: "Fictional example. Use separate cloths for bathrooms and kitchens." });
    await ingestDocument(owner, { scope: "property" as const, propertyId: 1, source: "Scope fixture", fictional: true, text: "Fictional example. Spare linen is in the blue cupboard." });
    const question = { property_id: 1, query: "Where is the spare linen?", role: "admin" };
    expect((await searchManuals({ db: runtime, userId: 2, role: "cleaner" }, question)).status).toBe("ok");
    await repo.releaseProperty(2, 1);
    expect((await searchManuals({ db: runtime, userId: 2, role: "cleaner" }, question)).status).toBe("forbidden");
    expect((await searchManuals({ db: runtime, userId: 2, role: "admin" }, question)).status).toBe("forbidden");
    expect((await searchManuals({ db: runtime, userId: 999, role: "admin" }, question)).status).toBe("forbidden");
    expect((await searchManuals({ db: runtime, userId: 1, role: "admin" }, { property_id: 1.5, query: "linen" })).status).toBe("invalid_input");
    const general = await searchManuals({ db: runtime, userId: 2, role: "cleaner" }, { query: "Can I use the same cloth in the bathroom and kitchen?" });
    expect(general.status).toBe("ok");
    expect(general.chunks.every((chunk) => chunk.property_id === null && chunk.scope === "general")).toBe(true);
  }, 30_000);

  it("separates general and private sources with the same label and permits zero-claim staff", async () => {
    const common = { source: "Shared source label", fictional: true };
    await ingestDocument(owner, { ...common, scope: "general", text: "Fictional example. Spare linen is in the general training cupboard." });
    await ingestDocument(owner, { ...common, scope: "property", propertyId: 1, text: "Fictional example. Spare linen is in the private silver box." });
    const query = "Where is the spare linen?";
    for (const actor of [{ userId: 1, role: "admin" as const }, { userId: 4, role: "cleaner" as const }]) {
      const result = await runTool("search_manuals", { db: runtime, ...actor }, { query });
      expect(result).toMatchObject({ status: "ok", chunks: [expect.objectContaining({ property_id: null, scope: "general" })] });
      expect(JSON.stringify(result)).not.toContain("silver box");
    }
    const privateResult = await searchManuals({ db: runtime, userId: 2, role: "cleaner" }, { property_id: 1, query });
    expect(privateResult.status).toBe("ok");
    expect(privateResult.chunks.every((chunk) => chunk.scope === "property" && chunk.property_id === 1)).toBe(true);
    expect(JSON.stringify(privateResult)).not.toContain("general training cupboard");
    const denied = await searchManuals({ db: runtime, userId: 4, role: "admin" }, { property_id: 1, scope: "general", query });
    expect(denied.status).toBe("forbidden"); expect(denied.chunks).toEqual([]);
  }, 30_000);

  it("serializes general-source replacement, rejects NULL duplicates and rolls back failures", async () => {
    const document = { scope: "general" as const, source: "General replacement fixture", fictional: true,
      text: "Fictional example. Report lost items to the Admin." };
    const otherOwner = new PostgresDatabase(process.env.POSTGRES_TEST_URL!);
    try { await Promise.all([ingestDocument(owner, document), ingestDocument(otherOwner, document)]); }
    finally { await otherOwner.close(); }
    const before = (await owner.query("SELECT chunk_text FROM staycrew.doc_chunks WHERE property_id IS NULL")).rows;
    expect(before).toEqual([{ chunk_text: document.text }]);
    await expect(owner.query(`INSERT INTO staycrew.doc_chunks
      (property_id, source, fictional, document_hash, chunk_index, chunk_text, embedding_model, embedding)
      SELECT property_id, source, fictional, document_hash, chunk_index, chunk_text, embedding_model, embedding
      FROM staycrew.doc_chunks WHERE property_id IS NULL LIMIT 1`)).rejects.toMatchObject({ code: "23505" });
    await expect(ingestDocument(runtime, document)).rejects.toMatchObject({ code: "42501" });
    await owner.query("ALTER TABLE staycrew.doc_chunks ADD CONSTRAINT general_reject CHECK (chunk_text NOT LIKE '%REJECT%')");
    try {
      await expect(ingestDocument(owner, { ...document, text: "Fictional example REJECT." })).rejects.toMatchObject({ code: "23514" });
      expect((await owner.query("SELECT chunk_text FROM staycrew.doc_chunks WHERE property_id IS NULL")).rows).toEqual(before);
    } finally { await owner.query("ALTER TABLE staycrew.doc_chunks DROP CONSTRAINT general_reject"); }
  }, 30_000);

  it("denies API readers, enforces model identity and validates manifest mappings", async () => {
    await ingestManifest(owner, resolve("knowledge/cleaner-sops/manifest.json"));
    const entry = { scope: "property", propertyId: 1, propertyName: "Unit 1", source: "Manifest validation", fictional: true, file: resolve("knowledge/cleaner-sops/regular-cleaning.md") };
    const invalidManifest = join(directory, "invalid-document-manifest.json");
    writeFileSync(invalidManifest, JSON.stringify([entry, entry]));
    await expect(ingestManifest(owner, invalidManifest)).rejects.toThrow("Duplicate document scope/source");
    writeFileSync(invalidManifest, JSON.stringify([{ ...entry, source: " " }]));
    await expect(ingestManifest(owner, invalidManifest)).rejects.toThrow("Invalid document manifest");
    for (const invalid of [{ ...entry, scope: "general" }, { ...entry, scope: undefined }]) {
      writeFileSync(invalidManifest, JSON.stringify([invalid]));
      await expect(ingestManifest(owner, invalidManifest)).rejects.toThrow("Invalid document manifest");
    }
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.doc_chunks WHERE source = $1", [entry.source])).rows[0].count).toBe(0);
    for (const role of ["anon", "authenticated", "service_role"]) {
      await expect(owner.transaction(async (client) => {
        await client.query(`SET LOCAL ROLE ${role}`);
        await client.query("SELECT * FROM staycrew.doc_chunks");
      })).rejects.toMatchObject({ code: "42501" });
    }
    await owner.query("UPDATE staycrew.doc_chunks SET embedding_model = 'different-model'");
    expect((await searchManuals({ db: runtime, userId: 2, role: "cleaner" }, { query: "How should I report damage?" })).status).toBe("no_matches");
    await owner.query("UPDATE staycrew.properties SET name = 'Different property' WHERE id = 1");
    writeFileSync(invalidManifest, JSON.stringify([entry]));
    await expect(ingestManifest(owner, invalidManifest)).rejects.toThrow("ID/name");
    await expect(ingestDocument(owner, { scope: "property" as const, propertyId: 999, source: "missing", fictional: true, text: "Fictional example." })).rejects.toThrow("does not exist");
    await expect(ingestDocument(owner, { scope: "property" as const, propertyId: 1, source: "empty", fictional: true, text: " " })).rejects.toThrow("Invalid");
    // A partial rollout or a failed model/database lookup must fail closed.
    await owner.query("ALTER TABLE staycrew.doc_chunks RENAME TO unavailable_fixture");
    try {
      expect((await searchManuals({ db: runtime, userId: 1, role: "admin" }, { property_id: 1, query: "Where is the linen?" })).status).toBe("unavailable");
    } finally { await owner.query("ALTER TABLE staycrew.unavailable_fixture RENAME TO doc_chunks"); }
  }, 30_000);

  it("chunks by actual model tokens and produces repeatable normalized embeddings", async () => {
    const text = "Fictional example. Spare linen is beside the laundry sink. ".repeat(70);
    const chunks = await chunkDocument(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect((await embed(chunk, "passage")).length).toBe(384);
    const first = await embed("Where is the linen?", "query");
    const second = await embed("Where is the linen?", "query");
    expect(first).toEqual(second);
    expect(Math.hypot(...first)).toBeCloseTo(1, 5);
  }, 30_000);
});

describe("database access boundaries and constraints", () => {
  it("keeps the stock tables in SQLite parity and revokes Data API access to tables and sequences", async () => {
    const tables = ["tool_access", "stock_items", "stocktake_sessions", "stock_counts", "purchase_orders",
      "purchase_order_lines", "deliveries", "delivery_lines", "soiled_linen_reports"];
    const roles = ["anon", "authenticated", "service_role"];
    const { rows: columns } = await owner.query<{ table_name: string; column_name: string; udt_name: string; is_nullable: string }>(`
      SELECT table_name, column_name, udt_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'staycrew' AND table_name = ANY($1::text[]) ORDER BY ordinal_position`, [tables]);
    const typeMap: Record<string, string> = { int4: "INTEGER", int8: "INTEGER", bool: "INTEGER", text: "TEXT", date: "TEXT", timestamptz: "TEXT" };
    for (const table of tables) {
      const sqlite = fixture.prepare("SELECT name, type, [notnull] OR pk AS required FROM pragma_table_info(?) ORDER BY cid")
        .all(table) as { name: string; type: string; required: number }[];
      expect(sqlite.length, table).toBeGreaterThan(0);
      expect(columns.filter((column) => column.table_name === table).map((column) => ({
        name: column.column_name, type: typeMap[column.udt_name] ?? column.udt_name, required: column.is_nullable === "NO" ? 1 : 0,
      })), table).toEqual(sqlite);
      expect((await owner.query("SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass", [`staycrew.${table}`])).rows)
        .toEqual([{ relrowsecurity: true }]);
      const privileges = await owner.query(`SELECT role,
          has_table_privilege(role::name, $1, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN') AS table_access,
          has_sequence_privilege(role::name, $2, 'USAGE, SELECT, UPDATE') AS sequence_access
        FROM unnest($3::text[]) AS roles(role)`, [`staycrew.${table}`, `staycrew.${table}_id_seq`, roles]);
      expect(privileges.rows, table).toEqual(roles.map((role) => ({ role, table_access: false, sequence_access: false })));
    }
  });

  it("denies Data API roles even when they can bypass RLS", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      await expect(owner.transaction(async (client) => {
        await client.query(`SET LOCAL ROLE ${role}`);
        await client.query("SELECT * FROM staycrew.users");
      })).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("enables RLS on every table and gives non-backend readers no rows", async () => {
    const tables = (await owner.query("SELECT relrowsecurity FROM pg_class WHERE relnamespace = 'staycrew'::regnamespace AND relkind = 'r'")).rows;
    expect(tables).toHaveLength(18);
    expect(tables.every((row) => row.relrowsecurity)).toBe(true);
    await owner.transaction(async (client) => {
      await client.query("GRANT USAGE ON SCHEMA staycrew TO staycrew_probe; GRANT SELECT ON staycrew.users TO staycrew_probe");
      await client.query("SET LOCAL ROLE staycrew_probe");
      expect((await client.query("SELECT * FROM staycrew.users")).rows).toEqual([]);
    });
  });
  it("lets the backend read/write application data but denies DDL", async () => {
    await expect(runtime.assertRuntimePrivileges()).resolves.toBeUndefined();
    await expect(owner.assertRuntimePrivileges()).rejects.toThrow("non-owner runtime role");
    expect((await repo.getLeaderboard()).length).toBe(3);
    await expect(runtime.query("CREATE TABLE staycrew.not_allowed (id integer)")).rejects.toMatchObject({ code: "42501" });
  });
  it("enforces normalized property names, Slack uniqueness and slot bounds", async () => {
    await expect(repo.createProperty(" unit 1 ", "other")).rejects.toMatchObject({ code: "23505" });
    await expect(runtime.query("UPDATE staycrew.cleaners SET slack_user_id = 'UEVAL2' WHERE user_id = 3")).rejects.toMatchObject({ code: "23505" });
    await expect(runtime.query("INSERT INTO staycrew.picks (cleaner_id, property_id, slot) VALUES (2, 4, 0)")).rejects.toMatchObject({ code: "23514" });
  });
  it("returns a reusable connection after a failed transaction", async () => {
    await expect(runtime.transaction(async (client) => {
      await client.query("INSERT INTO staycrew.properties (name, address) VALUES ('rollback-only', 'fixture')");
      throw new Error("deliberate rollback");
    })).rejects.toThrow("deliberate rollback");
    expect((await repo.getProperties()).some((row) => row.name === "rollback-only")).toBe(false);
  });
});

describe("multi-connection claim and capacity behavior", () => {
  it("allows exactly one winner when different cleaners race for the same property", async () => {
    const results = await Promise.all([repo.claimProperty(2, 4), second.claimProperty(3, 4)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toEqual({ ok: false, reason: "already-claimed" });
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.picks WHERE property_id = 4")).rows[0].count).toBe(1);
  });
  it("serializes competing claims for one cleaner's last slot", async () => {
    await repo.overrideRank(2, "awesome");
    const extra = await repo.createProperty("Extra", "fixture");
    expect((await repo.claimProperty(2, extra.id)).ok).toBe(true);
    const results = await Promise.all([repo.claimProperty(2, 3), second.claimProperty(2, 4)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toEqual({ ok: false, reason: "no-free-slot" });
    expect((await repo.getMyStatus(2))?.picks).toHaveLength(3);
  });
  it("does not lose a slot when parallel claims fit within capacity", async () => {
    const results = await Promise.all([repo.claimProperty(2, 3), second.claimProperty(2, 4)]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect((await repo.getMyStatus(2))?.picks.map((pick) => pick.slot)).toEqual([1, 2, 3]);
  });
  it("enforces ownership on release and reuses the first available slot", async () => {
    expect(await repo.releaseProperty(3, 1)).toEqual({ ok: false, reason: "forbidden" });
    expect((await repo.releaseProperty(2, 1)).ok).toBe(true);
    const claimed = await repo.claimProperty(2, 4);
    expect(claimed.ok && claimed.pick.slot).toBe(1);
  });
  it("preserves earliest slots and the new cap when a claim races a demotion", async () => {
    for (let i = 0; i < 3; i++) {
      const property = await repo.createProperty(`Owned ${i}`, "fixture");
      expect((await repo.claimProperty(2, property.id)).ok).toBe(true);
    }
    await Promise.all([repo.overrideRank(2, "awesome"), second.claimProperty(2, 4)]);
    const status = await repo.getMyStatus(2);
    expect(status?.rank).toBe("awesome");
    expect(status?.picks.map((pick) => pick.slot)).toEqual([1, 2, 3]);
    expect(status?.slots_remaining).toBe(0);
  });
  it("recomputes rankings using the shared scoring engine and trims normal picks", async () => {
    await repo.applyReviewBatch([]);
    expect((await repo.getMyStatus(4))?.rank).toBe("normal");
    expect((await repo.getMyStatus(2))?.score).toBe(4.75);
    expect((await repo.getMyStatus(3))?.rank).toBe("legend");
  });
});

describe("durable state across PostgreSQL instances", () => {
  const input = { channel:"CTEST",threadTs:"1700000000.1",slackUserId:"UEVAL2",text:"status" };
  it("retains a proposal when a different Node process confirms it", async () => {
    await runTool("propose_claim_property",{ db:runtime,role:"cleaner",userId:2 },{ property_id:4 });
    const id=(await getProposal(peer,2))!.id;
    const script=`import { PostgresDatabase } from './src/db/postgres.ts';
      import { runTool } from './src/assistant/tools.ts';
      const db=new PostgresDatabase(process.env.DATABASE_URL);
      try { console.log(await runTool('execute_pending_action',{ db,role:'cleaner',userId:2,pendingProposalId:process.env.TEST_PROPOSAL_ID })); }
      finally { await db.close(); }`;
    const result=execFileSync(process.execPath,["--input-type=module","-e",script],{
      env:{ ...process.env,DATABASE_URL:runtimeConnection,TEST_PROPOSAL_ID:id },encoding:"utf8",stdio:["ignore","pipe","pipe"] });
    expect(result).toContain("Claimed Unit 4");
    expect((await repo.getProperties()).find((row)=>row.id===4)?.owner).toBe("alice");
    expect(await getProposal(runtime,2)).toBeUndefined();
  });
  it("sends a legible failure after exhausting assistant retries",async () => {
    const jobs=new SlackJobs(runtime);await jobs.enqueue("EvModelFailure",input);
    await owner.query("UPDATE staycrew.slack_jobs SET attempts=4");
    const replies:string[]=[];
    expect(await runSlackWorker(peer,{ runAssistant:async()=>{ throw new Error("private provider error"); },
      postThreadReply:async(_c,_t,text)=>{ replies.push(text); } })).toBe(1);
    expect(replies).toEqual(["Could not complete that request right now. Please try again."]);
  });
  it("reads a proposal on another pool and expires it using database time", async () => {
    await setProposal(runtime,2,"claim_property",{ propertyId:4 },"Claim Unit 4.");
    const stored=await getProposal(peer,2);
    expect(stored?.type).toBe("claim_property");
    expect((await owner.query("SELECT payload FROM staycrew.pending_proposals")).rows[0].payload).not.toContain("propertyId");
    await owner.query("UPDATE staycrew.pending_proposals SET expires_at=clock_timestamp()-interval '1 second'");
    expect(await getProposal(peer,2)).toBeUndefined();
  });
  it("refuses a confirmation or cancellation for a replaced proposal", async () => {
    await setProposal(runtime,2,"claim_property",{ propertyId:4 },"Claim Unit 4.");
    const original=(await getProposal(runtime,2))!;
    await setProposal(peer,2,"release_property",{ pickId:1 },"Release Unit 1.");
    const ctx={ db:runtime,role:"cleaner" as const,userId:2,pendingProposalId:original.id };
    expect(await runTool("execute_pending_action",ctx)).toBe("Nothing pending to confirm.");
    expect(await clearProposal(runtime,2,original.id)).toBe(false);
    expect((await getProposal(peer,2))?.type).toBe("release_property");
    expect((await repo.getMyStatus(2))?.picks).toHaveLength(1);
  });
  it("rolls back action writes, proposal consumption, and notifications together", async () => {
    await setProposal(runtime,1,"review_batch",{ items:[] },"Submit reviews.");
    let notified=0;
    const before=(await owner.query("SELECT count(*) AS count FROM staycrew.reviews")).rows[0].count;
    await expect(withProposal(runtime,1,undefined,async () => {
      await runtime.query("INSERT INTO staycrew.reviews (cleaner_id,stars,period) VALUES (2,5,'2026-11')");
      runtime.afterCommit(() => { notified++; });
      throw new Error("injected interruption");
    })).rejects.toThrow("injected interruption");
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.reviews")).rows[0].count).toBe(before);
    expect(await getProposal(peer,1)).toBeDefined();expect(notified).toBe(0);
    await withProposal(runtime,1,undefined,async () => { runtime.afterCommit(() => { notified++; });expect(notified).toBe(0); });
    expect(notified).toBe(1);expect(await getProposal(peer,1)).toBeUndefined();
  });
  it("stages only password hashes and tolerates a duplicate within a confirmed account batch", async () => {
    const ctx={ db:runtime,role:"admin" as const,userId:1,
      attachedFile:{ name:"accounts.csv",content:"username,password\nfresh,pw-fixture\nalice,duplicate-fixture" } };
    await runTool("propose_create_cleaners_from_file",ctx);
    const value=(await getProposal(peer,1))!.data as { rows:{ username:string;passwordHash:string }[] };
    expect(JSON.stringify(value)).not.toContain("pw-fixture");
    expect(await verifyPassword("pw-fixture",value.rows[0].passwordHash)).toBe(true);
    expect(await runTool("execute_pending_action",{ ...ctx,db:peer })).toContain("Created 1 cleaner account(s).");
    expect(await repo.authenticate("fresh","pw-fixture")).toMatchObject({ role:"cleaner" });
  });
  it("deduplicates simultaneous event deliveries across pools and encrypts their input", async () => {
    const first=new SlackJobs(runtime),second=new SlackJobs(peer);
    await Promise.all([first.enqueue("EvDuplicate",input),second.enqueue("EvDuplicate",input)]);
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.slack_jobs")).rows[0].count).toBe(1);
    const claims=await Promise.all([first.claim(),second.claim()]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const job=claims.find(Boolean)!;
    expect(job.payload).not.toContain(input.text);expect(first.input(job)).toEqual(input);
  });
  it("recovers an abandoned lease and rejects the old worker's checkpoint", async () => {
    const first=new SlackJobs(runtime),second=new SlackJobs(peer);
    await first.enqueue("EvAbandoned",input);const old=(await first.claim())!;
    expect(await second.claim()).toBeUndefined();
    await owner.query("UPDATE staycrew.slack_jobs SET available_at=clock_timestamp()-interval '1 second'");
    const replacement=(await second.claim())!;
    expect(replacement.lease_token).not.toBe(old.lease_token);
    expect(await first.checkpoint(old,"stale")).toBe(false);
    expect(await second.checkpoint(replacement,"current")).toBe(true);
  });
  it("retries a checkpointed reply on another instance without re-running the assistant", async () => {
    const jobs=new SlackJobs(runtime);await jobs.enqueue("EvRetry",input);
    let modelCalls=0,posts=0;
    const replies:string[]=[];
    const deps={ runAssistant:async () => { modelCalls++;return "fixture reply"; },
      postThreadReply:async (_c:string,_t:string,text:string) => { replies.push(text);if (++posts===1) throw new Error("outbound fixture failure"); } };
    expect(await runSlackWorker(runtime,deps)).toBe(0);
    await owner.query("UPDATE staycrew.slack_jobs SET available_at=clock_timestamp()-interval '1 second'");
    expect(await runSlackWorker(peer,deps)).toBe(1);
    expect(modelCalls).toBe(1);expect(replies).toEqual(["fixture reply","fixture reply"]);
    expect((await owner.query("SELECT status,payload,response FROM staycrew.slack_jobs")).rows[0]).toEqual({ status:"completed",payload:null,response:null });
  });
  it("serializes messages for one Slack user and permits other users to proceed", async () => {
    const first=new SlackJobs(runtime),second=new SlackJobs(peer);
    await first.enqueue("EvOrder1",input);await first.enqueue("EvOrder2",input);
    const initial=(await first.claim())!;expect(initial.event_id).toBe("EvOrder1");
    expect(await second.claim()).toBeUndefined();
    await second.enqueue("EvOther",{ ...input,slackUserId:"UEVAL3" });
    expect((await second.claim())?.event_id).toBe("EvOther");
    await first.complete(initial);expect((await second.claim())?.event_id).toBe("EvOrder2");
  });
  it("bounds retries, erases exhausted payloads, and removes expired event markers", async () => {
    const jobs=new SlackJobs(runtime);await jobs.enqueue("EvExhausted",input);
    await owner.query("UPDATE staycrew.slack_jobs SET attempts=5,available_at=clock_timestamp()-interval '1 second'");
    await jobs.cleanup();expect(await jobs.claim()).toBeUndefined();
    expect((await owner.query("SELECT status,payload,response FROM staycrew.slack_jobs")).rows[0]).toEqual({ status:"dead",payload:null,response:null });
    await owner.query("UPDATE staycrew.slack_jobs SET expires_at=clock_timestamp()-interval '1 second'");
    await jobs.cleanup();expect((await owner.query("SELECT * FROM staycrew.slack_jobs")).rows).toEqual([]);
  });
  it("keeps durable payload tables inaccessible to all Data API roles", async () => {
    for (const role of ["anon","authenticated","service_role"]) for (const table of ["pending_proposals","slack_jobs","tool_access","stock_items","stocktake_sessions","stock_counts","purchase_orders","purchase_order_lines","deliveries","delivery_lines","soiled_linen_reports"]) {
      await expect(owner.transaction(async (client) => {
        await client.query(`SET LOCAL ROLE ${role}`);await client.query(`SELECT * FROM staycrew.${table}`);
      })).rejects.toMatchObject({ code:"42501" });
    }
  });
});

describe("PostgreSQL assistant integration", () => {
  it("consumes one proposal before concurrent async confirmations can duplicate a review batch", async () => {
    const ctx = { db: runtime, role: "admin" as const, userId: 1,
      attachedFile: { name: "reviews.csv", content: "username,stars\nalice,5\n" } };
    await runTool("propose_review_batch_from_file", ctx);
    const before = (await owner.query("SELECT count(*) AS count FROM staycrew.reviews")).rows[0].count;
    const results = await Promise.all([runTool("execute_pending_action", ctx), runTool("execute_pending_action", { ...ctx, db: peer })]);
    expect(results.filter((result) => result === "Submitted 1 review(s).")).toHaveLength(1);
    expect(results.filter((result) => result === "Nothing pending to confirm.")).toHaveLength(1);
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.reviews")).rows[0].count).toBe(before + 1);
  });
  it("passes all 28 golden-set messages against real PostgreSQL", async () => {
    const report = await runEvals("replay", undefined, async () => {
      await owner.query(`TRUNCATE ${IMPORT_TABLES.map((table) => `staycrew.${table.name}`).join(", ")} RESTART IDENTITY CASCADE`);
      await importSqliteToPostgres({ source, manifest, target: owner });
      return new PostgresDatabase(runtimeConnection);
    });
    mkdirSync("data/evals", { recursive: true });
    const orchestration = process.env.ASSISTANT_ORCHESTRATION ?? "legacy";
    const output = `data/evals/postgres-replay-${orchestration}-${randomUUID()}.json`;
    writeFileSync(output, JSON.stringify({ ...report, orchestration }, null, 2) + "\n", { flag: "wx" });
    console.log(`PostgreSQL replay report: ${output}`);
    expect(report.results.filter((row) => !row.passed)).toEqual([]);
    expect(report.messages).toBe(28);
  });
  it("retains role scoping and proposal ownership with asynchronous database tools", async () => {
    const ctx = { db: runtime, role: "cleaner" as const, userId: 2 };
    await expect(runTool("get_reviews_summary", ctx)).rejects.toThrow("not available");
    await runTool("propose_claim_property", ctx, { property_id: 4 });
    expect((await getProposal(runtime, 2))?.type).toBe("claim_property");
    expect((await repo.getProperties()).find((row) => row.id === 4)?.owner).toBeNull();
    expect(await runTool("execute_pending_action", { ...ctx, userId: 3 })).toBe("Nothing pending to confirm.");
    expect(await runTool("execute_pending_action", ctx)).toContain("Claimed Unit 4");
    expect((await repo.getProperties()).find((row) => row.id === 4)?.owner).toBe("alice");
  });
  it("executes the real SDK tool loop and records usage only after async completion", async () => {
    const replay = await startReplayServer();
    const keys = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ASSISTANT_TEST_STUB"];
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    const scenario = GOLDEN_SET.find((item) => item.id === "confirm-claim")!;
    const ctx = { db: runtime, role: "cleaner" as const, userId: 2 };
    process.env.ANTHROPIC_BASE_URL = replay.baseURL;
    process.env.ANTHROPIC_AUTH_TOKEN = "local-replay-only";
    delete process.env.ASSISTANT_TEST_STUB;
    try {
      const before = await repo.getUsageSummary();
      for (const turn of scenario.turns) {
        replay.begin(turn);
        expect(await runAssistant(turn.message, ctx)).toContain("Unit 4");
        replay.verify();
      }
      expect((await repo.getUsageSummary()).totalRequests).toBe(before.totalRequests + 2);
      expect((await repo.getMyStatus(2))?.picks.some((pick) => pick.property_id === 4)).toBe(true);
    } finally {
      await replay.close();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });
});
