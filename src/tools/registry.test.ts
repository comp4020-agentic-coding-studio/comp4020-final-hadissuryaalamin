import { describe, expect, it } from "vitest";
import { TOOLS, toolsFor } from "./registry.ts";

const slugs = (tools: readonly { slug: string }[]) => tools.map((t) => t.slug);

describe("tool registry", () => {
  it("lists cleaner-performance for every signed-in role", () => {
    expect(slugs(toolsFor("admin", []))).toContain("cleaner-performance");
    expect(slugs(toolsFor("cleaner", []))).toContain("cleaner-performance");
  });

  it("lists stocktake-delivery for an admin with no grant", () => {
    expect(slugs(toolsFor("admin", []))).toContain("stocktake-delivery");
  });

  it("hides stocktake-delivery from a cleaner with no grant", () => {
    expect(slugs(toolsFor("cleaner", []))).not.toContain("stocktake-delivery");
  });

  it("shows stocktake-delivery to a cleaner holding the grant", () => {
    expect(slugs(toolsFor("cleaner", ["stocktake-delivery"]))).toContain("stocktake-delivery");
  });

  it("ignores grants for slugs that are not registered", () => {
    expect(slugs(toolsFor("cleaner", ["no-such-tool"]))).toEqual(["cleaner-performance"]);
  });

  it("registers each slug once", () => {
    expect(new Set(slugs(TOOLS)).size).toBe(TOOLS.length);
  });
});
