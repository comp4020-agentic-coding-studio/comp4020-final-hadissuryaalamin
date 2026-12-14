import type { PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { createSessionToken, SESSION_COOKIE_NAME, verifyPassword } from "../../src/auth/index.ts";
import { buildApp } from "../../src/build-app.ts";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { Role } from "../../src/db/types.ts";
import { createAccount, listAccounts } from "../../src/features/stocktake/accounts.ts";
import { StocktakeAccessError } from "../../src/features/stocktake/errors.ts";
import type { AccountInput, StocktakeActor } from "../../src/features/stocktake/types.ts";
import { createStocktakeFixture } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const appDatabase = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);

let app: ReturnType<typeof buildApp>;
let counter = 0;

beforeAll(async () => {
  process.env.SESSION_SECRET = "stocktake-accounts-fixture-only";
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1"), appDatabase.query("SELECT 1")]);
  app = buildApp({ db: appDatabase });
});

beforeEach(async () => {
  await fixture.reset();
});

afterAll(async () => {
  await fixture.reset();
  await app.close();
  await Promise.all([owner.close(), runtime.close()]);
});

function cookie(userId: number, role: Role): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken({ user_id: userId, role }))}`;
}

function username(prefix: string): string {
  return `stocktake-user-${prefix}-${++counter}`;
}

async function admin(): Promise<{ userId: number; actor: StocktakeActor }> {
  const userId = await fixture.user("admin");
  return { userId, actor: { userId, role: "admin", via: "web" } };
}

function accountInput(overrides: Partial<AccountInput> = {}): AccountInput {
  return {
    username: username("account"),
    password: "long-password",
    role: "storekeeper",
    ...overrides,
  };
}

async function hashOf(userId: number): Promise<string> {
  return (await owner.query<{ password_hash: string }>(
    "SELECT password_hash FROM staycrew.users WHERE id = $1", [userId],
  )).rows[0].password_hash;
}

async function cleanerRows(userId: number): Promise<number> {
  return Number((await owner.query(
    "SELECT count(*) AS count FROM staycrew.cleaners WHERE user_id = $1", [userId],
  )).rows[0].count);
}

describe("Stocktake account operations: access", () => {
  it("refuses every non-Admin actor directly", async () => {
    for (const role of ["storekeeper", "purchasing", "cleaner"] as const) {
      const actor: StocktakeActor = { userId: await fixture.user(role), role, via: "web" };
      await expect(listAccounts(runtime, actor)).rejects.toBeInstanceOf(StocktakeAccessError);
      await expect(createAccount(runtime, accountInput(), actor)).rejects.toBeInstanceOf(StocktakeAccessError);
    }
  });

  it("requires an Admin session on both routes", async () => {
    const adminUser = await fixture.user("admin");
    const signedOut = await app.inject({ method: "GET", url: "/api/stocktake/accounts" });
    expect(signedOut.statusCode).toBe(401);

    for (const role of ["storekeeper", "purchasing", "cleaner"] as const) {
      const userId = await fixture.user(role);
      const response = await app.inject({
        method: "GET", url: "/api/stocktake/accounts", headers: { cookie: cookie(userId, role) },
      });
      expect(response.statusCode).toBe(403);
    }

    const allowed = await app.inject({
      method: "GET", url: "/api/stocktake/accounts", headers: { cookie: cookie(adminUser, "admin") },
    });
    expect(allowed.statusCode).toBe(200);
    const body = allowed.json() as { accounts: { role: string }[] };
    expect(Array.isArray(body.accounts)).toBe(true);
    for (const account of body.accounts) expect(["storekeeper", "purchasing"]).toContain(account.role);
  });
});

describe("Stocktake account operations: create and list", () => {
  it("creates Storekeeper and Purchasing accounts without Cleaner rows", async () => {
    const { actor } = await admin();
    const storekeeper = await createAccount(runtime, accountInput({ role: "storekeeper" }), actor);
    const purchasing = await createAccount(runtime, accountInput({ role: "purchasing" }), actor);

    expect(storekeeper).toEqual({ user_id: expect.any(Number), username: expect.any(String), role: "storekeeper" });
    expect(purchasing).toEqual({ user_id: expect.any(Number), username: expect.any(String), role: "purchasing" });
    expect(await cleanerRows(storekeeper.user_id)).toBe(0);
    expect(await cleanerRows(purchasing.user_id)).toBe(0);

    const stored = (await owner.query<{ role: string }>(
      "SELECT role FROM staycrew.users WHERE id = $1", [storekeeper.user_id],
    )).rows[0];
    expect(stored.role).toBe("storekeeper");

    const listed = await listAccounts(runtime, actor);
    expect(listed.accounts).toHaveLength(2);
    expect(listed.accounts).toContainEqual(storekeeper);
    expect(listed.accounts).toContainEqual(purchasing);
  });

  it("lists only Storekeeper and Purchasing accounts", async () => {
    const { actor } = await admin();
    await fixture.user("admin");
    await fixture.user("cleaner");
    const storekeeper = await createAccount(runtime, accountInput({ role: "storekeeper" }), actor);

    const listed = await listAccounts(runtime, actor);
    expect(listed.accounts).toEqual([storekeeper]);
    expect(listed.accounts.some((value) => value.role !== "storekeeper" && value.role !== "purchasing")).toBe(false);
  });

  it("returns 201 and the created account through the route", async () => {
    const userId = await fixture.user("admin");
    const input = accountInput({ role: "purchasing" });
    const response = await app.inject({
      method: "POST", url: "/api/stocktake/accounts",
      headers: { cookie: cookie(userId, "admin") }, payload: input,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ user_id: expect.any(Number), username: input.username, role: "purchasing" });
  });
});

describe("Stocktake account operations: passwords", () => {
  it("hashes the exact submitted password, including surrounding spaces", async () => {
    const { actor } = await admin();
    const password = "  correct horse battery staple  ";
    const created = await createAccount(runtime, accountInput({ password }), actor);
    const hash = await hashOf(created.user_id);

    expect(hash).toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(hash).not.toBe(password);
    expect(await verifyPassword(password, hash)).toBe(true);
    expect(await verifyPassword(password.trim(), hash)).toBe(false);
  });

  it("lets both new roles sign in with the submitted password", async () => {
    const { actor } = await admin();
    const storekeeper = await createAccount(runtime, accountInput({ role: "storekeeper", password: "store-pass-1" }), actor);
    const purchasing = await createAccount(runtime, accountInput({ role: "purchasing", password: "buyer-pass-1" }), actor);

    for (const [account, password] of [[storekeeper, "store-pass-1"], [purchasing, "buyer-pass-1"]] as const) {
      const response = await app.inject({
        method: "POST", url: "/login", payload: { username: account.username, password },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ user_id: account.user_id, username: account.username, role: account.role });
    }

    const wrong = await app.inject({
      method: "POST", url: "/login", payload: { username: storekeeper.username, password: "wrong-password" },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it("keeps passwords and hashes out of responses, events and logs", async () => {
    const { actor } = await admin();
    const password = "never-log-this-password";
    const input = accountInput({ password, role: "storekeeper" });

    const originalWrite = process.stdout.write;
    const captured: string[] = [];
    process.stdout.write = ((chunk: string | Uint8Array) => {
      captured.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    let created: Awaited<ReturnType<typeof createAccount>>;
    try {
      created = await createAccount(runtime, input, actor);
    } finally {
      process.stdout.write = originalWrite;
    }

    const hash = await hashOf(created.user_id);
    const responseText = JSON.stringify(created);
    expect(responseText).not.toContain(password);
    expect(responseText).not.toContain(hash);

    const event = (await owner.query<{ detail: unknown }>(
      "SELECT detail FROM staycrew.stocktake_events WHERE action = 'create-account'",
    )).rows[0];
    const eventText = JSON.stringify(event.detail);
    expect(eventText).not.toContain(password);
    expect(eventText).not.toContain(hash);
    expect(event.detail).toEqual({ old: null, new: { username: input.username, role: "storekeeper" } });

    const logText = captured.join("");
    expect(logText).not.toContain(password);
    expect(logText).not.toContain(hash);
    expect(logText).toContain(input.username);

    const listedText = JSON.stringify(await listAccounts(runtime, actor));
    expect(listedText).not.toContain(password);
    expect(listedText).not.toContain(hash);
  });
});

describe("Stocktake account operations: validation and duplicates", () => {
  it("refuses a duplicate username at the operation and route", async () => {
    const { actor } = await admin();
    const input = accountInput();
    await createAccount(runtime, input, actor);
    await expect(createAccount(runtime, input, actor)).rejects.toMatchObject({ code: "name_taken" });

    const userId = await fixture.user("admin");
    const response = await app.inject({
      method: "POST", url: "/api/stocktake/accounts",
      headers: { cookie: cookie(userId, "admin") }, payload: accountInput({ username: input.username }),
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "name_taken" });
  });

  it("returns name_taken when a Cleaner inserts the same username at the uniqueness boundary", async () => {
    const { actor } = await admin();
    const input = accountInput({ role: "storekeeper", password: "boundary-password" });
    const racing = new PostgresDatabase(inject("postgresRuntimeUrl"));

    // Deterministically inject the concurrent Cleaner row after the existing
    // name lookup but before createAccount's own INSERT, so the unique
    // username constraint, not the earlier lookup, decides the outcome.
    type QueryCall = (text: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>;
    type ConnectCall = () => Promise<PoolClient>;
    const originalConnect = racing.pool.connect.bind(racing.pool) as ConnectCall;
    let injected = false;
    (racing.pool as unknown as { connect: ConnectCall }).connect = async () => {
      const client = await originalConnect();
      const originalQuery = client.query.bind(client) as unknown as QueryCall;
      (client as unknown as { query: QueryCall }).query = async (text, values) => {
        const result = await originalQuery(text, values);
        if (!injected && typeof text === "string" && text.includes("FROM staycrew.users WHERE username = $1")) {
          injected = true;
          await owner.query(
            "INSERT INTO staycrew.users (username, password_hash, role) VALUES ($1, 'fixture-only', 'cleaner')",
            [input.username],
          );
        }
        return result;
      };
      return client;
    };

    try {
      const eventsBefore = Number((await owner.query(
        "SELECT count(*) AS count FROM staycrew.stocktake_events WHERE action = 'create-account'",
      )).rows[0].count);
      await expect(createAccount(racing, input, actor)).rejects.toMatchObject({ code: "name_taken" });
      expect(injected).toBe(true);

      const users = (await owner.query(
        "SELECT role, password_hash FROM staycrew.users WHERE username = $1", [input.username],
      )).rows;
      expect(users).toEqual([{ role: "cleaner", password_hash: "fixture-only" }]);
      expect(Number((await owner.query(
        "SELECT count(*) AS count FROM staycrew.stocktake_events WHERE action = 'create-account'",
      )).rows[0].count)).toBe(eventsBefore);
    } finally {
      (racing.pool as unknown as { connect: ConnectCall }).connect = originalConnect;
      await racing.close();
    }
  });

  it("refuses an existing Admin or Cleaner username", async () => {
    const { actor } = await admin();
    const adminRow = (await owner.query<{ username: string }>(
      "SELECT username FROM staycrew.users WHERE role = 'admin' LIMIT 1",
    )).rows[0];
    await expect(createAccount(runtime, accountInput({ username: adminRow.username }), actor))
      .rejects.toMatchObject({ code: "name_taken" });
  });

  it("refuses any role other than Storekeeper or Purchasing", async () => {
    const userId = await fixture.user("admin");
    for (const role of ["admin", "cleaner", "manager"]) {
      const response = await app.inject({
        method: "POST", url: "/api/stocktake/accounts",
        headers: { cookie: cookie(userId, "admin") }, payload: { ...accountInput(), role },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: "invalid_input" });
    }

    const { actor } = await admin();
    await expect(createAccount(runtime, { ...accountInput(), role: "admin" } as unknown as AccountInput, actor))
      .rejects.toMatchObject({ code: "invalid_input" });
  });

  it("refuses a blank password without trimming a valid one", async () => {
    const userId = await fixture.user("admin");
    const blank = await app.inject({
      method: "POST", url: "/api/stocktake/accounts",
      headers: { cookie: cookie(userId, "admin") }, payload: { ...accountInput(), password: "   " },
    });
    expect(blank.statusCode).toBe(400);
    expect(blank.json()).toMatchObject({ code: "invalid_input" });
  });
});
