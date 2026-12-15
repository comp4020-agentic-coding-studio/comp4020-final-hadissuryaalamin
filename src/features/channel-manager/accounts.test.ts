import { describe, expect, it, vi, afterEach } from "vitest";
import { PostgresDatabase } from "../../db/postgres.ts";
import { ChannelManagerAccessError } from "./errors.ts";
import type { ChannelManagerActor } from "./types.ts";
import { createFrontdeskAccount, listFrontdeskAccounts } from "./accounts.ts";

const admin: ChannelManagerActor = { userId: 1, username: "ad", role: "admin", via: "web" };
const frontdeskActor: ChannelManagerActor = { userId: 2, username: "fd", role: "frontdesk", via: "web" };
const cleaner: ChannelManagerActor = { userId: 3, username: "cl", role: "cleaner", via: "web" };

type QueryCall = { text: string; values?: unknown[] };

/** Fake PostgreSQL: `handler(text)` returns rows; every query is recorded. */
function makeDb(handler: (text: string) => unknown) {
  const calls: QueryCall[] = [];
  const run = async (text: string, values?: unknown[]): Promise<{ rows: unknown[] }> => {
    calls.push({ text, values });
    const result = handler(text);
    return { rows: Array.isArray(result) ? result : [] };
  };
  // A real PostgresDatabase instance (no connection is opened until a query)
  // so requireChannelManagerDatabase accepts the fake.
  const db = new PostgresDatabase("postgres://localhost:5432/postgres");
  (db as unknown as { query: unknown }).query = run;
  (db as unknown as { transaction: unknown }).transaction = async (work: (c: unknown) => Promise<unknown>) => work({ query: run });
  return { db, calls };
}

function refuseDb() {
  return { db: new PostgresDatabase("postgres://localhost:5432/postgres") };
}

function captureAudit() {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  return { lines, restore: () => spy.mockRestore() };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("listFrontdeskAccounts", () => {
  it("allows admin and refuses frontdesk and cleaner", async () => {
    const { db } = makeDb(() => []);
    await expect(listFrontdeskAccounts(db, admin)).resolves.toEqual({ accounts: [] });
    for (const actor of [frontdeskActor, cleaner]) {
      const { db: db2 } = refuseDb();
      await expect(listFrontdeskAccounts(db2, actor)).rejects.toBeInstanceOf(ChannelManagerAccessError);
    }
  });
});

describe("createFrontdeskAccount", () => {
  it("refuses frontdesk and rejects invalid input", async () => {
    const { db } = refuseDb();
    await expect(createFrontdeskAccount(db, { username: "fd1", password: "Zx9-plain-Secret-Value!" }, frontdeskActor)).rejects.toBeInstanceOf(ChannelManagerAccessError);
    const { db: db2 } = makeDb(() => []);
    await expect(createFrontdeskAccount(db2, { username: "fd1" } as never, admin)).rejects.toMatchObject({ code: "invalid_input", status: 400 });
  });

  it("throws name_taken on a duplicate username", async () => {
    const { db } = makeDb((text) => {
      if (text.includes("SELECT id FROM staycrew.users WHERE username")) return [{ id: 1 }];
      return [];
    });
    await expect(createFrontdeskAccount(db, { username: "fd1", password: "Zx9-plain-Secret-Value!" }, admin)).rejects.toMatchObject({
      code: "name_taken",
      status: 409,
    });
  });

  it("creates an account without the password in the response, event or audit", async () => {
    const { db, calls } = makeDb((text) => {
      if (text.includes("SELECT id FROM staycrew.users WHERE username")) return [];
      if (text.includes("INSERT INTO staycrew.users")) return [{ id: 7, username: "fd1", role: "frontdesk" }];
      if (text.includes("INSERT INTO staycrew.cm_events")) return [{ id: 5 }];
      if (text.includes("SELECT username, role FROM staycrew.users WHERE id")) return [{ username: "fd1", role: "frontdesk" }];
      return [];
    });
    const audit = captureAudit();
    try {
      const account = await createFrontdeskAccount(db, { username: "fd1", password: "Zx9-plain-Secret-Value!" }, admin);
      expect(account).toBeDefined();
      for (const call of calls) {
        expect(JSON.stringify(call)).not.toContain("Zx9-plain-Secret-Value!");
      }
      for (const line of audit.lines) {
        expect(line).not.toContain("Zx9-plain-Secret-Value!");
      }
      expect(audit.lines.join(" ")).toContain("create-account");
    } finally {
      audit.restore();
    }
  });
});
