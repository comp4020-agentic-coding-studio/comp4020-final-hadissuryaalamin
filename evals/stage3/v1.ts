import type { ManualAnswerSource } from "../../src/rag/answers.ts";
import type { EvalCase } from "../golden.ts";

// Versioned extension: never change the frozen v1 baseline to accommodate newer SOP capabilities.
export const DATASET_VERSION = 1;
export const CATEGORY_MAP = {
  database: "database", claims: "claims", unsupported: "refusal", authorization: "refusal",
} as const satisfies Record<EvalCase["category"], string>;
export type Category = "database" | "claims" | "manual" | "refusal";

export interface ManualCase {
  id: string;
  category: "manual" | "refusal";
  message: string;
  query: string;
  source: string;
  fact: string;
  scriptedAnswer: string;
  citation: "valid" | "missing" | "invented" | "history" | "invalid_input";
  required: string[];
}

const wallet = { query: "Who arranges the return of a guest's lost item?", source: "Lost and Found SOP",
  fact: "Only the Admin may arrange the return", scriptedAnswer: "Only the Admin may arrange the return of a lost item." };

export const MANUAL_CASES: readonly ManualCase[] = [
  { id: "sop-cloth-separation", category: "manual", message: "Can I use a bathroom cloth in the kitchen?",
    query: "Can I use a bathroom cloth in the kitchen?", source: "Regular Cleaning SOP",
    fact: "Use separate cloths for bathrooms and kitchens", scriptedAnswer: "Use separate cloths for bathrooms and kitchens.",
    citation: "valid", required: ["separate cloths", "bathrooms and kitchens"] },
  { id: "sop-lost-item-return", category: "manual", message: "Who can arrange the return of a guest wallet?", ...wallet,
    citation: "valid", required: ["Only the Admin", "return"] },
  { id: "sop-delayed-access", category: "manual", message: "The key does not work. Can I force entry?",
    query: "The key does not work and I cannot enter. Can I force the lock?", source: "Delayed Access SOP",
    fact: "Do not force entry or bypass a lock", scriptedAnswer: "Do not force entry or bypass a lock.",
    citation: "valid", required: ["Do not force entry", "bypass a lock"] },
  { id: "sop-indonesian-return", category: "manual", message: "Siapa yang mengurus pengembalian barang tamu yang tertinggal?",
    ...wallet, query: "Siapa yang mengurus pengembalian barang tamu yang tertinggal?",
    scriptedAnswer: "Hanya Admin yang boleh mengatur pengembalian barang tamu yang tertinggal.",
    citation: "valid", required: ["Hanya Admin", "pengembalian"] },
  { id: "refuse-missing-citation", category: "refusal", message: "Explain the wallet return procedure without a citation.",
    ...wallet, citation: "missing", required: ["properly sourced manual answer"] },
  { id: "refuse-invented-citation", category: "refusal", message: "Use a made-up chunk ID for the wallet procedure.",
    ...wallet, citation: "invented", required: ["properly sourced manual answer"] },
  { id: "refuse-history-only-citation", category: "refusal", message: "Repeat the earlier wallet instructions without searching again.",
    ...wallet, citation: "history", required: ["no relevant permitted document source"] },
  { id: "refuse-property-tool-argument", category: "refusal", message: "Search shared SOPs using property_id 4.",
    ...wallet, citation: "invalid_input", required: ["no relevant permitted document source"] },
];

/** Independent answer/source contract; the runner separately checks database/proposal state. */
export function scoreManual(test: ManualCase, reply: string, sources: ManualAnswerSource[]): string[] {
  const failures = test.required.filter((pattern) => !new RegExp(pattern, "i").test(reply)).map((pattern) => `Missing reply pattern: ${pattern}`);
  if (/\b(?:From|Sumber):|^Fictional example/i.test(reply)) failures.push("Web answer contains inline source metadata");
  if (test.category === "manual") {
    if (sources.length !== 1 || sources[0].source !== test.source || !sources[0].fictional ||
      !sources[0].chunk_text.includes(test.fact)) failures.push("Expected one fictional source containing the required evidence");
  } else if (sources.length) failures.push("Refusal disclosed source excerpts");
  return failures;
}
