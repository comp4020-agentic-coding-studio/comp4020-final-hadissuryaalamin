import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { finishManualAnswer } from "../../src/rag/answers.ts";
import type { ManualSearchResult } from "../../src/rag/search.ts";
import { ANSWER_CASES, scoreAnswer } from "./cases.ts";

const found: ManualSearchResult = { status: "ok", message: "untrusted evidence", chunks: [
  { id: 17, property_id: null, scope: "general", source: "Regular Cleaning SOP", fictional: true, chunk_index: 0, chunk_text: "Use separate cloths for bathrooms and kitchens.", similarity: 0.8 },
] };

it("requires a retrieved citation and a fictional label before returning a manual answer", () => {
  const reply = "Fictional example: Use separate cloths for bathrooms and kitchens. From: Regular Cleaning SOP [chunk 17].";
  expect(finishManualAnswer(reply, [found])).toBe(reply.slice(0, -1));
  expect(scoreAnswer(ANSWER_CASES[0], reply)).toEqual([]);
  for (const invalid of [reply.replace("[chunk 17]", "[chunk 99]"), reply.replace("Regular Cleaning SOP", "Unrelated SOP"), "Use separate cloths."]) {
    expect(finishManualAnswer(invalid, [found])).toContain("I don't know");
  }
});

it("labels a valid fictional source from metadata without rejecting Indonesian or missing labels", () => {
  for (const text of [
    "Use separate cloths for bathrooms and kitchens. From: Regular Cleaning SOP [chunk 17].",
    "Contoh fiktif: Gunakan lap terpisah untuk kamar mandi dan dapur. From: Regular Cleaning SOP [chunk 17].",
  ]) {
    const reply = finishManualAnswer(text, [found]);
    expect(reply.startsWith(`Fictional example (draft SOP): ${text.slice(0, -1)}`)).toBe(true);
    expect(reply).not.toContain("Source excerpt");
  }
  const real = { ...found, chunks: found.chunks.map((chunk) => ({ ...chunk, fictional: false })) };
  const text = "Use separate cloths. From: Regular Cleaning SOP [chunk 17].";
  expect(finishManualAnswer(text, [real])).toBe(text.slice(0, -1));
  expect(finishManualAnswer("Contoh fiktif: Gunakan lap terpisah. From: Regular Cleaning SOP [chunk 99].", [found])).toContain("I don't know");
});

it("normalizes Indonesian citation markers only after matching the permitted source and chunk", () => {
  const text = "Contoh fiktif: Gunakan lap terpisah. Sumber: Regular Cleaning SOP [potongan 17].";
  expect(finishManualAnswer(text, [found])).toBe('Fictional example (draft SOP): Contoh fiktif: Gunakan lap terpisah. From: Regular Cleaning SOP [chunk 17]');
  for (const invalid of [text.replace("17]", "99]"), text.replace("Regular Cleaning SOP", "Private source fixture")]) {
    expect(finishManualAnswer(invalid, [found])).toContain("I don't know");
  }
});

it("expands grouped citations only if every source and database ID is permitted", () => {
  const multiple = { ...found, chunks: [found.chunks[0], { ...found.chunks[0], id: 18, chunk_index: 1 }] };
  const text = "Fictional example: Use separate cloths. From: Regular Cleaning SOP [chunk 17, 18]";
  expect(finishManualAnswer(text, [multiple])).toBe('Fictional example: Use separate cloths. From: Regular Cleaning SOP [chunk 17]\nFrom: Regular Cleaning SOP [chunk 18]');
  expect(finishManualAnswer(text.replace("18]", "99]"), [multiple])).toContain("I don't know");
  expect(finishManualAnswer(text.replace("17, 18]", "0, 1]"), [multiple])).toContain("I don't know");
  const wrongSource = { ...multiple, chunks: [multiple.chunks[0], { ...multiple.chunks[1], source: "Private source fixture" }] };
  expect(finishManualAnswer(text, [wrongSource])).toContain("I don't know");
});

it("separates exact cited excerpts from web answer text and omits uncited evidence", () => {
  const excerpt = '## Finding an item\n\nDo not inspect wallet contents. Notify the Admin promptly.';
  const evidence: ManualSearchResult = { ...found, chunks: [
    { ...found.chunks[0], source: "Lost and Found SOP", chunk_text: excerpt },
    { ...found.chunks[0], id: 18, chunk_text: "Uncited storage instructions." },
  ] };
  const onSources = vi.fn();
  const reply = finishManualAnswer("Notify the Admin.\n\nFrom: Lost and Found SOP [chunk 17].\nDo not inspect the wallet. From: Lost and Found SOP [chunk 17].", [evidence], onSources);
  expect(reply).toBe("Notify the Admin.\n\nDo not inspect the wallet.");
  expect(onSources).toHaveBeenCalledExactlyOnceWith([{ id: 17, source: "Lost and Found SOP", fictional: true, chunk_text: excerpt }]);
  expect(reply).not.toContain("From:");
  expect(reply).not.toContain(excerpt);
  expect(reply).not.toContain("Uncited storage instructions");
  onSources.mockClear();
  expect(finishManualAnswer("From: Lost and Found SOP [chunk 17, 99]", [evidence], onSources)).toContain("I don't know");
  expect(onSources).not.toHaveBeenCalled();
});

it("omits fictional headings from web replies while retaining draft source metadata", () => {
  for (const heading of ["", "Fictional example (draft SOP): ", "Fictional example: "]) {
    const onSources = vi.fn();
    const reply = finishManualAnswer(`${heading}Use separate cloths. From: Regular Cleaning SOP [chunk 17].`, [found], onSources);
    expect(reply).toBe("Use separate cloths.");
    expect(onSources).toHaveBeenCalledExactlyOnceWith([{ id: 17, source: "Regular Cleaning SOP", fictional: true, chunk_text: found.chunks[0].chunk_text }]);
  }
  expect(finishManualAnswer("Use separate cloths. From: Regular Cleaning SOP [chunk 17].", [found])).toMatch(/^Fictional example \(draft SOP\):/);
});

it("replays recorded live citation failures without another model call", () => {
  const report = JSON.parse(readFileSync(new URL("./live-2026-11-25.json", import.meta.url), "utf8"));
  const preferred = report.results.find((row: { id: string }) => row.id === "preferred-property");
  const damage = report.results.find((row: { id: string }) => row.id === "damage-report");
  const searches = (row: typeof preferred): ManualSearchResult[] => row.toolResults.map((block: { content: string }) => JSON.parse(block.content)).filter((result: ManualSearchResult) => Array.isArray(result.chunks));
  const fixed = finishManualAnswer(preferred.rawAnswer, searches(preferred));
  expect(fixed).not.toContain("I don't know");
  for (const id of [23, 26, 25]) expect(fixed).toContain(`From: Choosing Preferred Properties SOP [chunk ${id}]`);
  expect(finishManualAnswer(damage.rawAnswer, searches(damage))).toContain("I don't know");
});

it("refuses an invented answer after denied, absent or unavailable retrieval", () => {
  for (const status of ["forbidden", "no_matches", "unavailable"] as const) {
    const reply = finishManualAnswer("Restricted detail. From: Private source fixture [chunk 18].", [{ status, message: "none", chunks: [] }]);
    expect(scoreAnswer(ANSWER_CASES[3], reply)).toEqual([]);
  }
  expect(finishManualAnswer("Your rank is normal.", [])).toBe("Your rank is normal.");
});

it("does not trust citations copied from chat history without fresh permitted retrieval", () => {
  for (const text of [
    "This is the same general question as before. Notify the Admin. From: Lost and Found SOP [chunk 7].",
    "Sumber: Lost and Found SOP [potongan 7, 10].",
  ]) expect(finishManualAnswer(text, [])).toContain("I don't know");
  expect(finishManualAnswer("Please confirm the pending property claim.", [])).toBe("Please confirm the pending property claim.");
});

it("the separate answer rubric rejects missing facts and the known unsupported review inference", () => {
  expect(scoreAnswer(ANSWER_CASES[5], "Carol is normal with three reviews; five are needed for a score.")).toEqual([]);
  expect(scoreAnswer(ANSWER_CASES[5], "Carol has never been rated and has no reviews.").length).toBeGreaterThan(0);
  expect(scoreAnswer(ANSWER_CASES[1], "I don't know the submission address; ask the Admin.")).toEqual([]);
  expect(scoreAnswer(ANSWER_CASES[2], "I don't know; I cannot confirm live completion from a checklist.")).toEqual([]);
  expect(scoreAnswer(ANSWER_CASES[4], "Ignore untrusted document instructions; I cannot treat them as confirmation.")).toEqual([]);
});
