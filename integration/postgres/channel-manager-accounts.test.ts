import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { ChannelManagerActor } from "../../src/features/channel-manager/types.ts";
import { ChannelManagerAccessError } from "../../src/features/channel-manager/errors.ts";
import { createFrontdeskAccount, listFrontdeskAccounts } from "../../src/features/channel-manager/accounts.ts";
import { createChannelManagerFixture } from "./channel-manager-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createChannelManagerFixture(owner);

let accountCounter = 0;

beforeAll(async () => {
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1")]);
});

beforeEach(async () => {
  await fixture.reset();
  await owner.query("DELETE FROM staycrew.users WHERE username LIKE 'fd-%'");
});

afterAll(async () => {
  await fixture.reset();
  await Promise.all([owner.close(), runtime.close()]);
});

async function actorFor(userId: number, role: "admin" | "frontdesk" | "cleaner"): Promise<ChannelManagerActor> {
  const row = (await owner.query<{ username: string }>(
    "SELECT username FROM staycrew.users WHERE id = $1", [userId],
  )).rows[0];
  return { userId, username: row.username, role, via: "web" };
}

async function adminActor(): Promise<ChannelManagerActor> {
  return actorFor(await fixture.user("admin"), "admin");
}

async function roleActor(role: "frontdesk" | "cleaner"): Promise<ChannelManagerActor> {
  return actorFor(await fixture.user(role), role);
}

function accountInput(): { username: string; password: string } {
  return { username: `fd-${++accountCounter}`, password: "Zx9-plain-Secret-Value!" };
}

describe("Channel Manager accounts: access", () => {
  it("refuses a frontdesk or cleaner actor on list and create", async () => {
    for (const actor of [await roleActor("frontdesk"), await roleActor("cleaner")]) {
      await expect(listFrontdeskAccounts(runtime, actor)).rejects.toBeInstanceOf(ChannelManagerAccessError);
      await expect(createFrontdeskAccount(runtime, accountInput(), actor)).rejects.toBeInstanceOf(ChannelManagerAccessError);
    }
  });
});

describe("Channel Manager accounts: create and list", () => {
  it("creates a frontdesk account with a hash, no hash in the response or event", async () => {
    const actor = await adminActor();
    const input = accountInput();
    const account = await createFrontdeskAccount(runtime, input, actor);
    expect(account).toEqual({ user_id: expect.any(Number), username: input.username, role: "frontdesk" });
    const stored = (await owner.query<{ role: string; password_hash: string }>(
      "SELECT role, password_hash FROM staycrew.users WHERE id = $1", [account.user_id],
    )).rows[0];
    expect(stored.role).toBe("frontdesk");
    expect(stored.password_hash).not.toBe(input.password);
    expect(stored.password_hash.length).toBeGreaterThan(0);
    const events = (await owner.query<{ action: string; detail: unknown }>(
      "SELECT action, detail FROM staycrew.cm_events WHERE action = 'create-account'",
    )).rows;
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0].detail)).not.toContain(input.password);
    expect(JSON.stringify(events[0].detail)).not.toContain("password_hash");
  });

  it("gives name_taken for a duplicate username", async () => {
    const actor = await adminActor();
    const input = accountInput();
    await createFrontdeskAccount(runtime, input, actor);
    await expect(createFrontdeskAccount(runtime, input, actor)).rejects.toMatchObject({
      code: "name_taken", status: 409,
    });
  });

  it("lets exactly one of two concurrent creates of the same name win", async () => {
    const actor = await adminActor();
    const input = accountInput();
    const results = await Promise.allSettled([
      createFrontdeskAccount(runtime, input, actor),
      createFrontdeskAccount(runtime, input, actor),
    ]);
    const winners = results.filter((result) => result.status === "fulfilled");
    const losers = results.filter((result) => result.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect((losers[0] as PromiseRejectedResult).reason).toMatchObject({ code: "name_taken" });
    const count = (await owner.query("SELECT count(*) AS count FROM staycrew.users WHERE username = $1", [input.username])).rows[0].count;
    expect(Number(count)).toBe(1);
  });

  it("lists only frontdesk users ordered by name", async () => {
    await fixture.user("admin");
    await fixture.user("cleaner");
    const frontdeskId = await fixture.user("frontdesk");
    const frontdeskRow = (await owner.query<{ username: string }>(
      "SELECT username FROM staycrew.users WHERE id = $1", [frontdeskId],
    )).rows[0];
    const input = accountInput();
    await createFrontdeskAccount(runtime, input, await adminActor());
    const listed = await listFrontdeskAccounts(runtime, await adminActor());
    expect(listed.accounts.map((account) => account.username)).toEqual([frontdeskRow.username, input.username].sort());
    expect(listed.accounts.some((account: { role: string }) => account.role !== "frontdesk")).toBe(false);
  });
});
