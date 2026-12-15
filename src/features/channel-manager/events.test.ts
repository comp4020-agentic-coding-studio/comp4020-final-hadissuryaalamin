import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { recordCmEvent, redactDetail } from "./events.ts";
import type { ChannelManagerActor } from "./types.ts";

function fakeClient(calls: unknown[][]): PoolClient {
  return {
    query: async (_text: string, values: unknown[]) => {
      calls.push(values);
      return { rows: [{ id: 5 }] };
    },
  } as unknown as PoolClient;
}

const user: ChannelManagerActor = { userId: 2, username: "fd", role: "frontdesk", via: "web" };
const system: ChannelManagerActor = { userId: null, username: "system", role: "system", via: "webhook" };

describe("redactDetail", () => {
  it("hides credential-like keys at any depth", () => {
    expect(redactDetail({
      ok: 1,
      api_key: "abc",
      nested: { Authorization: "Bearer x", webhook_secret: "s", list: [{ token: "t", keep: "k" }] },
    })).toEqual({
      ok: 1,
      api_key: "[redacted]",
      nested: { Authorization: "[redacted]", webhook_secret: "[redacted]", list: [{ token: "[redacted]", keep: "k" }] },
    });
  });
});

describe("recordCmEvent", () => {
  it("stores a user event with redacted detail", async () => {
    const calls: unknown[][] = [];
    const id = await recordCmEvent(fakeClient(calls), user, {
      action: "block.create", entityType: "block", entityId: 9, propertyId: 3, detail: { label: "AC", user_api_key: "k" },
    });
    expect(id).toBe(5);
    expect(calls[0]).toEqual([2, "web", "block.create", 3, "block", "9", JSON.stringify({ label: "AC", user_api_key: "[redacted]" })]);
  });

  it("stores a system event with no user", async () => {
    const calls: unknown[][] = [];
    await recordCmEvent(fakeClient(calls), system, { action: "sync.run", entityType: "feed", entityId: "feed" });
    expect(calls[0].slice(0, 3)).toEqual([null, "webhook", "sync.run"]);
  });

  it("refuses an event with no action or an inconsistent actor", async () => {
    await expect(recordCmEvent(fakeClient([]), user, { action: " ", entityType: "x", entityId: 1 })).rejects.toThrow();
    const bad = { userId: 2, username: "fd", role: "frontdesk", via: "cron" } as unknown as ChannelManagerActor;
    await expect(recordCmEvent(fakeClient([]), bad, { action: "a", entityType: "x", entityId: 1 })).rejects.toThrow();
  });
});
