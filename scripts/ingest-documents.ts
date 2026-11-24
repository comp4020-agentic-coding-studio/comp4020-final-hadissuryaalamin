import { readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PostgresDatabase } from "../src/db/postgres.ts";
import { ingestDocument, type DocumentInput } from "../src/rag/documents.ts";

/** Explicit manifests avoid silently assigning filenames to live properties. */
export async function ingestManifest(db: PostgresDatabase, manifestPath: string): Promise<number> {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  if (!Array.isArray(manifest) || !manifest.length) throw new Error("Expected a nonempty document manifest array");
  const documents: DocumentInput[] = [];
  const seen = new Set<string>();
  for (const entry of manifest) {
    if (!entry || typeof entry !== "object" || typeof entry.file !== "string" ||
      (entry.scope !== "general" && entry.scope !== "property") || typeof entry.source !== "string" ||
      !entry.source.trim() || entry.source.length > 200 || /[\r\n]/.test(entry.source) ||
      typeof entry.fictional !== "boolean" ||
      ![".md", ".txt"].includes(extname(entry.file).toLowerCase())) throw new Error("Invalid document manifest entry");
    if (entry.scope === "general" ? ("propertyId" in entry || "propertyName" in entry)
      : (!Number.isSafeInteger(entry.propertyId) || entry.propertyId <= 0 || typeof entry.propertyName !== "string" || !entry.propertyName.trim())) {
      throw new Error("Invalid document manifest scope/property mapping");
    }
    const key = JSON.stringify([entry.scope, entry.propertyId ?? null, entry.source.trim()]);
    if (seen.has(key)) throw new Error("Duplicate document scope/source in manifest");
    seen.add(key);
    if (entry.scope === "property") {
      const property = (await db.query("SELECT name FROM staycrew.properties WHERE id = $1", [entry.propertyId])).rows[0];
      if (property?.name !== entry.propertyName) throw new Error("Manifest property ID/name does not match the target database");
    }
    const text = readFileSync(resolve(dirname(manifestPath), entry.file), "utf8");
    if (!text.trim() || Buffer.byteLength(text) > 1_000_000) throw new Error("Document must contain text and be at most 1 MB");
    if (entry.fictional && !/fictional/i.test(text)) throw new Error("Fictional documents must be visibly labelled");
    const content = { source: entry.source, fictional: entry.fictional, text };
    documents.push(entry.scope === "general" ? { ...content, scope: "general" }
      : { ...content, scope: "property", propertyId: entry.propertyId });
  }
  // Validate every mapping/file before replacing any sources. Each source is atomic.
  let total = 0;
  for (const document of documents) total += await ingestDocument(db, document);
  return total;
}

async function main() {
  const [manifest, ...flags] = process.argv.slice(2);
  if (!manifest || flags.some((flag) => flag !== "--allow-remote")) throw new Error("Usage: node scripts/ingest-documents.ts <manifest.json> [--allow-remote]");
  const connection = process.env.RAG_DATABASE_URL;
  if (!connection) throw new Error("Set explicit RAG_DATABASE_URL to an ingestion owner connection");
  const url = new URL(connection);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && !flags.includes("--allow-remote")) {
    throw new Error("Remote ingestion requires --allow-remote after reviewing the target and content mapping");
  }
  const db = new PostgresDatabase(connection);
  try { console.log(`Ingested ${await ingestManifest(db, resolve(manifest))} document chunks.`); }
  finally { await db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => { console.error("Document ingestion failed; check the target, manifest, migration and model cache. No credentials are logged."); process.exitCode = 1; });
}
