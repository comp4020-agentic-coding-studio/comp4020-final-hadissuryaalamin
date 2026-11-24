import { createHash } from "node:crypto";
import { PostgresDatabase } from "../db/postgres.ts";
import { chunkDocument, embed, EMBEDDING_ID, vectorLiteral } from "./embeddings.ts";

interface DocumentContent {
  source: string;
  fictional: boolean;
  text: string;
}

export type DocumentInput = DocumentContent & (
  | { scope: "general"; propertyId?: never }
  | { scope: "property"; propertyId: number }
);

export async function ingestDocument(db: PostgresDatabase, document: DocumentInput): Promise<number> {
  const { scope, source, fictional, text } = document;
  if ((scope !== "general" && scope !== "property") ||
    (scope === "general" && "propertyId" in document) ||
    (scope === "property" && (!Number.isSafeInteger(document.propertyId) || document.propertyId <= 0)) ||
    typeof source !== "string" ||
    !source.trim() || source.length > 200 || /[\r\n]/.test(source) || typeof fictional !== "boolean" ||
    typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > 1_000_000) {
    throw new Error("Invalid document scope or content (maximum 1 MB, source label maximum 200 characters)");
  }
  const propertyId = scope === "property" ? document.propertyId : null;
  if (propertyId !== null && !(await db.query("SELECT id FROM staycrew.properties WHERE id = $1", [propertyId])).rows[0]) {
    throw new Error("Document property does not exist");
  }
  const chunks = await chunkDocument(text);
  const embeddings: number[][] = [];
  for (const chunk of chunks) embeddings.push(await embed(chunk, "passage"));
  const hash = createHash("sha256").update(text).digest("hex");
  await db.transaction(async (client) => {
    if (propertyId !== null) await client.query("SELECT id FROM staycrew.properties WHERE id = $1 FOR UPDATE", [propertyId]);
    // General documents have no property row to lock; serialize replacement by source.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(["staycrew.doc_chunks", propertyId, source.trim()])]);
    await client.query("DELETE FROM staycrew.doc_chunks WHERE property_id IS NOT DISTINCT FROM $1::bigint AND source = $2", [propertyId, source.trim()]);
    for (const [index, chunk] of chunks.entries()) {
      await client.query(`INSERT INTO staycrew.doc_chunks
        (property_id, source, fictional, document_hash, chunk_index, chunk_text, embedding_model, embedding)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::extensions.vector)`,
      [propertyId, source.trim(), fictional, hash, index, chunk, EMBEDDING_ID, vectorLiteral(embeddings[index])]);
    }
  });
  return chunks.length;
}
