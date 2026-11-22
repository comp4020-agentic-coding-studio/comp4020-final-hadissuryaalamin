import { describe, expect, it } from "vitest";
import { seal, unseal } from "./crypto.ts";

describe("persistent state encryption", () => {
  it("round trips without storing plaintext and randomizes repeated values", () => {
    process.env.SESSION_SECRET="encryption-fixture-only";
    const value={ text:"private fixture text" };
    const encrypted=seal(value,"job:1");
    expect(encrypted).not.toContain(value.text);
    expect(seal(value,"job:1")).not.toBe(encrypted);
    expect(unseal(encrypted,"job:1")).toEqual(value);
  });
  it("rejects tampering, another owner, and a rotated secret without leaking content", () => {
    process.env.SESSION_SECRET="encryption-fixture-only";
    const encrypted=seal("private fixture text","job:1");
    expect(() => unseal(encrypted,"job:2")).toThrow("could not be decrypted");
    const parts=encrypted.split(".");
    parts[3]=(parts[3][0]==="A" ? "B" : "A")+parts[3].slice(1);
    expect(() => unseal(parts.join("."),"job:1")).toThrow("could not be decrypted");
    process.env.SESSION_SECRET="rotated-fixture-only";
    expect(() => unseal(encrypted,"job:1")).toThrow("could not be decrypted");
  });
});
