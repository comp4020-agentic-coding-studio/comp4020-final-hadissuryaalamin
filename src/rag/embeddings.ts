import { resolve } from "node:path";
import { tmpdir } from "node:os";

export const EMBEDDING_MODEL = "Xenova/multilingual-e5-small";
export const EMBEDDING_REVISION = "761b726dd34fb83930e26aab4e9ac3899aa1fa78";
export const EMBEDDING_ID = `${EMBEDDING_MODEL}@${EMBEDDING_REVISION}:q8:mean:normalized:e5-query-passage-v1`;
export const EMBEDDING_DIMENSIONS = 384;
export const MODEL_TOKEN_LIMIT = 512;
export const CHUNK_TOKEN_LIMIT = 224;

export function embeddingInput(text: string, purpose: "query" | "passage"): string {
  return `${purpose}: ${text}`;
}

async function loadExtractor() {
  const { env, pipeline } = await import("@huggingface/transformers");
  env.cacheDir = process.env.RAG_MODEL_CACHE ?? (process.env.VERCEL === "1"
    ? resolve(tmpdir(), "staycrew-models") : resolve("data", "models"));
  // CPU-only and bounded threads also work on small serverless instances.
  return pipeline("feature-extraction", EMBEDDING_MODEL, {
    revision: EMBEDDING_REVISION, dtype: "q8", device: "cpu",
    session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
  });
}

let extractor: ReturnType<typeof loadExtractor> | undefined;
function getExtractor() {
  return extractor ??= loadExtractor().catch((error: unknown) => { extractor = undefined; throw error; });
}

export function vectorLiteral(values: number[]): string {
  if (values.length !== EMBEDDING_DIMENSIONS || !values.every(Number.isFinite) ||
    !values.some((value) => value !== 0)) throw new Error("Expected a finite nonzero 384-dimensional embedding");
  return JSON.stringify(values);
}

export async function embed(text: string, purpose: "query" | "passage"): Promise<number[]> {
  const model = await getExtractor();
  const input = embeddingInput(text, purpose);
  // Reject oversized input rather than silently losing the answer at truncation.
  if (model.tokenizer.encode(input).length > MODEL_TOKEN_LIMIT) throw new Error("Embedding input exceeds 512 tokens");
  const output = await model(input, { pooling: "mean", normalize: true });
  const values = Array.from(output.data, Number);
  vectorLiteral(values);
  return values;
}

/** Preserve readable text while respecting the actual model tokenizer. */
export function splitText(text: string, tokenCount: (text: string) => number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let start = 0;
  while (start < words.length) {
    let end = Math.min(start + 220, words.length);
    while (end > start && tokenCount(words.slice(start, end).join(" ")) > CHUNK_TOKEN_LIMIT) end--;
    if (end === start) throw new Error("A document word exceeds the chunk token limit");
    chunks.push(words.slice(start, end).join(" "));
    if (end === words.length) break;
    start = Math.max(start + 1, end - 24);
  }
  return chunks;
}

export async function chunkDocument(text: string): Promise<string[]> {
  const model = await getExtractor();
  // Keep separate topics together and include E5's passage prefix in the budget.
  return text.split(/(?=^#{1,6}\s)/m).flatMap((section) =>
    splitText(section, (value) => model.tokenizer.encode(embeddingInput(value, "passage")).length));
}
