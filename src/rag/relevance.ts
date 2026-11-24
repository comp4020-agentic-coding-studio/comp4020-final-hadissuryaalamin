import { resolve } from "node:path";
import { tmpdir } from "node:os";

export const RELEVANCE_MODEL = "cross-encoder/mmarco-mMiniLMv2-L12-H384-v1";
export const RELEVANCE_REVISION = "1427fd652930e4ba29e8149678df786c240d8825";
export const RELEVANCE_ID = `${RELEVANCE_MODEL}@${RELEVANCE_REVISION}:model_quint8_avx2`;
// Calibrated on the bilingual SOP development set; this is not a probability.
export const MIN_RELEVANCE_LOGIT = -3;

async function loadRelevanceModel() {
  const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import("@huggingface/transformers");
  env.cacheDir = process.env.RAG_MODEL_CACHE ?? (process.env.VERCEL === "1"
    ? resolve(tmpdir(), "staycrew-models") : resolve("data", "models"));
  const options = { revision: RELEVANCE_REVISION };
  const tokenizer = await AutoTokenizer.from_pretrained(RELEVANCE_MODEL, options);
  const model = await AutoModelForSequenceClassification.from_pretrained(RELEVANCE_MODEL, {
    ...options, device: "cpu", dtype: "fp32", model_file_name: "model_quint8_avx2",
    session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
  });
  return { tokenizer, model };
}

let loaded: ReturnType<typeof loadRelevanceModel> | undefined;

export async function relevanceScores(question: string, excerpts: string[]): Promise<number[]> {
  if (!excerpts.length) return [];
  loaded ??= loadRelevanceModel().catch((error: unknown) => { loaded = undefined; throw error; });
  const { tokenizer, model } = await loaded;
  const input = tokenizer(excerpts.map(() => question), { text_pair: excerpts, padding: true, truncation: false });
  if (input.input_ids.dims[1] > 512) throw new Error("Relevance input exceeds 512 tokens");
  const output = await model(input);
  const scores = Array.from(output.logits.data, Number);
  if (scores.length !== excerpts.length || !scores.every(Number.isFinite)) throw new Error("Invalid relevance scores");
  return scores;
}
