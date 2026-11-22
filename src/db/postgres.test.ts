import { Client, types } from "pg";
import { describe, expect, it } from "vitest";
import { compileApplicationSql, postgresConfig } from "./postgres.ts";

describe("PostgreSQL connection and statement boundaries", () => {
  it("does not expose a malformed connection string in an error", () => {
    const value = "postgres://owner:private-fixture@invalid host/db";
    let failure: unknown;
    try { postgresConfig(value); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({ message: "Invalid PostgreSQL connection URL" });
    expect(String(failure)).not.toContain("private-fixture");
    expect(failure).not.toHaveProperty("input");
  });
  it("keeps certificate verification enabled even when a remote URL requests insecure SSL", () => {
    const config = postgresConfig("postgresql://user:fixture@example.test/db?ssl=false&sslmode=no-verify");
    const client = new Client(config) as unknown as { connectionParameters: { ssl: { rejectUnauthorized: boolean } } };
    expect(client.connectionParameters.ssl.rejectUnauthorized).toBe(true);
  });
  it("uses pool-local parsers without altering pg's global integer parser", () => {
    const config = postgresConfig("postgresql://user:fixture@127.0.0.1/test");
    expect(config.types?.getTypeParser(20)("42")).toBe(42);
    expect(types.getTypeParser(20)("42")).toBe("42");
    expect(() => config.types?.getTypeParser(20)("9007199254740993")).toThrow("safe range");
  });
  it("does not rewrite question marks or table names inside SQL literals and comments", () => {
    expect(compileApplicationSql("SELECT 'FROM users ?' AS note FROM users WHERE username = ? -- JOIN cleaners ?\nAND role = ?"))
      .toBe("SELECT 'FROM users ?' AS note FROM staycrew.users WHERE username = $1 -- JOIN cleaners ?\nAND role = $2");
  });
});
