import type { ManualChunk, ManualSearchResult } from "./search.ts";
import type { TelemetryScope } from "../assistant/telemetry.ts";

export type ManualAnswerSource = Pick<ManualChunk, "id" | "source" | "fictional" | "chunk_text">;

/** Fail closed on missing/invented provenance; semantic correctness still needs evaluation. */
export function finishManualAnswer(text: string, searches: ManualSearchResult[], onSources?: (sources: ManualAnswerSource[]) => void,
  observation?: Pick<TelemetryScope, "update">): string {
  const citationPattern = /\b(?:From|Sumber): ([^\r\n]+?) \[(?:chunk|potongan) (\d+(?:\s*,\s*\d+)*)\]\.?/gi;
  const citations = [...text.matchAll(citationPattern)];
  if (!searches.length && !citations.length) {
    observation?.update({ citationStatus: "not_needed", sourceCount: 0 });
    return text;
  }
  const chunks = searches.flatMap((result) => result.chunks);
  if (!chunks.length) {
    observation?.update({ citationStatus: "no_evidence", sourceCount: 0 });
    return "I don't know: no relevant permitted document source is available. Ask an Admin for an approved source.";
  }
  const cited = citations.flatMap((match) => match[2].split(",").map((id) => chunks.find((chunk) => chunk.id === Number(id.trim()) && chunk.source === match[1])));
  if (!cited.length || cited.some((chunk) => !chunk)) {
    observation?.update({ citationStatus: "invalid", sourceCount: 0 });
    return "I don't know enough to give a properly sourced manual answer. Ask an Admin to check the SOP or property document.";
  }
  observation?.update({ citationStatus: "valid", sourceCount: new Set(cited.map((chunk) => chunk!.id)).size });
  const normalized = text.replace(citationPattern, (_match, source: string, ids: string) =>
    onSources ? "" : ids.split(",").map((id) => `From: ${source} [chunk ${Number(id.trim())}]`).join("\n"))
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, "\n\n").trim();
  onSources?.([...new Map(cited.map((chunk) => {
    const { id, source, fictional, chunk_text } = chunk!;
    return [id, { id, source, fictional, chunk_text }] as const;
  })).values()]);
  // Web callers retain draft status in source metadata instead of an answer heading.
  if (onSources) return normalized.replace(/^Fictional example(?:\s*\(draft SOP\))?\s*:\s*/i, "");
  // Plain-text callers retain the label because they have no source panel.
  if (cited.some((chunk) => chunk?.fictional) && !/^Fictional example\b/i.test(normalized.trimStart())) {
    return `Fictional example (draft SOP): ${normalized}`;
  }
  return normalized;
}
