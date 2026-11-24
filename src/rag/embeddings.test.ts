import { describe, expect, it } from "vitest";
import { CHUNK_TOKEN_LIMIT, embeddingInput, splitText, vectorLiteral } from "./embeddings.ts";

describe("document boundaries", () => {
  it("distinguishes E5 document and question prefixes, including Indonesian input", () => {
    expect(embeddingInput("Use separate cloths.", "passage")).toBe("passage: Use separate cloths.");
    expect(embeddingInput("Lap kamar mandi boleh dipakai di dapur?", "query")).toBe("query: Lap kamar mandi boleh dipakai di dapur?");
  });
  it("keeps every word, bounded chunks and overlap without a nonterminating short chunk", () => {
    const words = Array.from({ length: 600 }, (_, index) => `word${index}`);
    const chunks = splitText(words.join(" "), (text) => text.split(" ").length * 2 + 2);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every((chunk) => chunk.split(" ").length * 2 + 2 <= CHUNK_TOKEN_LIMIT)).toBe(true);
    expect(new Set(chunks.flatMap((chunk) => chunk.split(" ")))).toEqual(new Set(words));
    expect(chunks[1].split(" ").slice(0, 24)).toEqual(chunks[0].split(" ").slice(-24));
    expect(splitText("  ", () => 0)).toEqual([]);
    expect(() => splitText("oversized", () => 225)).toThrow("word exceeds");
  });
  it("rejects wrong dimensions, zero vectors and nonfinite values before SQL", () => {
    expect(() => vectorLiteral([1])).toThrow();
    expect(() => vectorLiteral(Array(384).fill(0))).toThrow();
    expect(() => vectorLiteral(Array(384).fill(NaN))).toThrow();
    expect(JSON.parse(vectorLiteral(Array(384).fill(1)))).toHaveLength(384);
  });
});
