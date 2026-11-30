import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseEnv } from "node:util";
import { createEvalFixture } from "../../evals/fixtures.ts";
import { IMPORT_TABLES } from "../import-sqlite-postgres.ts";
import { hashPassword } from "../../src/auth/password.ts";
import { chunkDocument, embed, EMBEDDING_ID, vectorLiteral } from "../../src/rag/embeddings.ts";
import { PREVIEW_PROJECT, PREVIEW_ROLE, assertPreviewEnvironment } from "./runtime.ts";
import { PREVIEW_MODEL_TOKEN } from "./model.ts";

const literal = (value: unknown): string => value === null ? "null" : typeof value === "number" && Number.isFinite(value)
  ? String(value) : typeof value === "boolean" ? String(value) : `'${String(value).replaceAll("'", "''")}'`;

/** Prepare synthetic seed SQL and private logins, without connecting to any database. */
async function main() {
  const settings = parseEnv(readFileSync("data/stage3-preview-db/connection.env", "utf8"));
  const checked = JSON.parse(readFileSync("data/stage3-preview-db/setup-receipt.json", "utf8"));
  assert(checked.project === PREVIEW_PROJECT && checked.databasePreparationComplete && checked.upstreamTlsVerified);
  const directory = resolve(`data/stage3-preview/seed-${randomUUID()}`);
  mkdirSync(directory, { recursive: true });
  const env = { ...settings, VERCEL: "1", VERCEL_ENV: "preview", ASSISTANT_TEST_STUB: "0", SLACK_TEST_STUB: "1",
    ASSISTANT_ORCHESTRATION: "langgraph", ANTHROPIC_AUTH_TOKEN: PREVIEW_MODEL_TOKEN, ANTHROPIC_MODEL: "scripted-replay",
    ASSISTANT_TELEMETRY: "0", LANGSMITH_TRACING: "false", LANGCHAIN_TRACING_V2: "false",
    SESSION_SECRET: randomBytes(32).toString("base64url"), SLACK_SIGNING_SECRET: randomBytes(32).toString("base64url"),
    SLACK_CHANNEL_ID: "CSTAGE3SYNTHETIC", CRON_SECRET: randomBytes(32).toString("base64url"),
    NODE_OPTIONS: "--experimental-require-module" };
  assertPreviewEnvironment(env);
  writeFileSync(`${directory}/preview.env`, Object.entries(env).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
  const tables = [...IMPORT_TABLES.map((table) => table.name), "pending_proposals", "slack_jobs", "doc_chunks"];
  const sql = ["begin;", `lock table ${tables.map((table) => `staycrew.${table}`).join(",")} in exclusive mode;`,
    `do $guard$ begin if not exists(select 1 from pg_roles where rolname='${PREVIEW_ROLE}') or ${tables.map((table) => `exists(select 1 from staycrew.${table})`).join(" or ")} then raise exception 'Refusing seed: target must be the empty isolated Preview'; end if; end $guard$;`];
  const db = createEvalFixture();
  const accounts: { id: number; username: string; role: string; password: string }[] = [];
  try {
    for (const table of IMPORT_TABLES) {
      const rows = db.prepare(`select ${table.columns.join(",")} from ${table.name} order by ${table.key}`).all() as Record<string, unknown>[];
      for (const row of rows) {
        if (table.name === "users") {
          const password = randomBytes(24).toString("base64url");
          accounts.push({ id: Number(row.id), username: String(row.username), role: String(row.role), password });
          row.password_hash = await hashPassword(password);
        }
        sql.push(`insert into staycrew.${table.name}(${table.columns.join(",")}) values(${table.columns.map((column) => literal(row[column])).join(",")});`);
      }
      if (table.key === "id") sql.push(`alter table staycrew.${table.name} alter column id restart with ${Math.max(0, ...rows.map((row) => Number(row.id))) + 1};`);
    }
  } finally { db.close(); }
  writeFileSync(`${directory}/logins.json`, JSON.stringify({ project: PREVIEW_PROJECT, synthetic: true, accounts }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  const corpus = resolve("documents/cleaner-sops/manifest.json");
  const manifest = JSON.parse(readFileSync(corpus, "utf8")) as { file: string; scope: string; source: string; fictional: boolean }[];
  let chunks = 0;
  for (const document of manifest) {
    assert(document.scope === "general" && document.fictional === true);
    const text = readFileSync(resolve(dirname(corpus), document.file), "utf8");
    const hash = createHash("sha256").update(text).digest("hex");
    for (const [index, chunk] of (await chunkDocument(text)).entries()) {
      const vector = vectorLiteral(await embed(chunk, "passage"));
      sql.push(`insert into staycrew.doc_chunks(property_id,source,fictional,document_hash,chunk_index,chunk_text,embedding_model,embedding) values(null,${literal(document.source)},true,${literal(hash)},${index},${literal(chunk)},${literal(EMBEDDING_ID)},${literal(vector)}::extensions.vector);`);
      chunks++;
    }
  }
  assert.equal(chunks, 31);
  sql.push("commit;");
  const query = sql.join("\n") + "\n";
  writeFileSync(`${directory}/seed.sql`, query, { flag: "wx", mode: 0o600 });
  const receipt = { directory, project: PREVIEW_PROJECT, preparedAt: new Date().toISOString(), accounts: accounts.length,
    chunks, sqlSha256: createHash("sha256").update(query).digest("hex"), applied: false, synthetic: true, paidApiCalls: 0 };
  writeFileSync(`${directory}/receipt.json`, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify(receipt));
}

main().catch(() => { console.error("Synthetic Preview data preparation failed; no hosted write or paid request was attempted."); process.exitCode = 1; });
