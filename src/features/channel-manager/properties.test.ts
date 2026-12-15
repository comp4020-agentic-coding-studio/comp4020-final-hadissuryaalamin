import { describe, expect, it, vi, afterEach } from "vitest";
import { PostgresDatabase } from "../../db/postgres.ts";
import { ChannelManagerAccessError } from "./errors.ts";
import type { ChannelManagerActor } from "./types.ts";
import {
  createPropertyIframeToken,
  connectPropertyToChannex,
  listChannelProperties,
  pushFullAri,
  registerPropertyWebhook,
  resyncPropertyAri,
  updatePropertySettings,
} from "./properties.ts";
import type { ChannexClient } from "./channex-client.ts";

const admin: ChannelManagerActor = { userId: 1, username: "ad", role: "admin", via: "web" };
const frontdeskActor: ChannelManagerActor = { userId: 2, username: "fd", role: "frontdesk", via: "web" };
const cleaner: ChannelManagerActor = { userId: 3, username: "cl", role: "cleaner", via: "web" };

type QueryCall = { text: string; values?: unknown[] };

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

function propertyRow(overrides: Record<string, unknown> = {}) {
  return {
    property_id: 1,
    name: "P1",
    address: "1 Main St",
    currency: "AUD",
    timezone: "UTC",
    base_rate: 150,
    default_min_stay: 1,
    check_in_time: "15:00",
    check_out_time: "10:00",
    channex_property_id: null,
    channex_room_type_id: null,
    channex_rate_plan_id: null,
    channex_webhook_id: null,
    connection_status: "not_connected",
    ari_sync_pending: false,
    last_synced_at: null,
    last_error: null,
    ...overrides,
  };
}

function fakeChannexClient() {
  const calls: { method: string; args: unknown }[] = [];
  const client = {
    calls,
    appUrl: "https://staging.channex.io",
    async pushAvailability(ranges: unknown[]) {
      calls.push({ method: "pushAvailability", args: ranges });
    },
    async pushRestrictions(ranges: unknown[]) {
      calls.push({ method: "pushRestrictions", args: ranges });
    },
    async registerWebhook(input: unknown) {
      calls.push({ method: "registerWebhook", args: input });
      return { webhook_id: "wh-1" };
    },
    async createOneTimeToken(input: { channex_property_id: string; username: string }) {
      calls.push({ method: "createOneTimeToken", args: input });
      return "tok-1";
    },
    async fetchRevisionFeed() {
      throw new Error("not used in these tests");
    },
    async ackRevision() {
      throw new Error("not used in these tests");
    },
  };
  return { client: client as unknown as ChannexClient, calls };
}

function captureAudit() {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  return { lines, restore: () => spy.mockRestore() };
}

function assertSecretAbsent(secret: string, calls: QueryCall[], lines: string[]) {
  for (const call of calls) {
    expect(JSON.stringify(call)).not.toContain(secret);
  }
  for (const line of lines) {
    expect(line).not.toContain(secret);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("listChannelProperties", () => {
  it("allows frontdesk and refuses cleaner", async () => {
    const { db } = makeDb(() => []);
    await expect(listChannelProperties(db, frontdeskActor)).resolves.toEqual({ properties: [] });
    const { db: db2 } = refuseDb();
    await expect(listChannelProperties(db2, cleaner)).rejects.toBeInstanceOf(ChannelManagerAccessError);
  });
});

describe("updatePropertySettings", () => {
  it("refuses frontdesk", async () => {
    const { db } = refuseDb();
    await expect(updatePropertySettings(db, 1, { base_rate: 200 }, frontdeskActor)).rejects.toBeInstanceOf(ChannelManagerAccessError);
  });

  it("rejects invalid input", async () => {
    const { db } = makeDb(() => []);
    await expect(updatePropertySettings(db, 1, {} as never, admin)).rejects.toMatchObject({ code: "invalid_input", status: 400 });
  });

  it("throws property_not_found when the property row is missing", async () => {
    const { db } = makeDb(() => []);
    await expect(updatePropertySettings(db, 1, { base_rate: 200 }, admin)).rejects.toMatchObject({ code: "property_not_found", status: 404 });
  });

  it("updates settings for admin and records an audit", async () => {
    const { db } = makeDb((text) => {
      if (text.includes("SELECT id FROM staycrew.properties")) return [{ id: 1 }];
      if (text.includes("INSERT INTO staycrew.cm_events")) return [{ id: 5 }];
      return [];
    });
    const audit = captureAudit();
    try {
      const id = await updatePropertySettings(db, 1, { base_rate: 200 }, admin);
      expect(id).toBe(1);
      expect(audit.lines.join(" ")).toContain("update-property-settings");
    } finally {
      audit.restore();
    }
  });
});

describe("connectPropertyToChannex", () => {
  it("refuses frontdesk, missing client and already-connected properties", async () => {
    const { db } = refuseDb();
    await expect(connectPropertyToChannex(db, null, 1, { mode: "create" } as never, frontdeskActor, {})).rejects.toBeInstanceOf(ChannelManagerAccessError);
    const { db: db2 } = makeDb(() => []);
    await expect(connectPropertyToChannex(db2, null, 1, { mode: "create" } as never, admin, {})).rejects.toMatchObject({ code: "channex_unconfigured", status: 503 });
    const { db: db3 } = makeDb(() => []);
    await expect(connectPropertyToChannex(db3, fakeChannexClient().client, 1, { mode: "create" } as never, admin, {})).rejects.toMatchObject({ code: "property_not_found", status: 404 });
    const { db: db4 } = makeDb(() => [propertyRow({ channex_property_id: "cx-1", channex_room_type_id: "r", channex_rate_plan_id: "t", connection_status: "connected" })]);
    await expect(connectPropertyToChannex(db4, fakeChannexClient().client, 1, { mode: "link", channex_property_id: "cx-2", channex_room_type_id: "r2", channex_rate_plan_id: "t2" } as never, admin, {})).rejects.toMatchObject({ code: "already_connected", status: 409 });
  });

  it("create mode does not call createProperty for an already connected property", async () => {
    const { db } = makeDb(() => [propertyRow({ channex_property_id: "cx-1", channex_room_type_id: "r", channex_rate_plan_id: "t", connection_status: "connected" })]);
    const { client, calls } = fakeChannexClient();
    await expect(connectPropertyToChannex(db, client, 1, { mode: "create" } as never, admin, {})).rejects.toMatchObject({ code: "already_connected", status: 409 });
    expect(calls.map((call) => call.method)).not.toContain("createProperty");
  });

  it("link mode refuses a channex_property_id stored for another property", async () => {
    const { db } = makeDb((text) => {
      if (text.includes("FROM staycrew.properties p")) return [propertyRow()];
      if (text.includes("SELECT property_id FROM staycrew.cm_properties WHERE channex_property_id")) return [{ property_id: 99 }];
      return [];
    });
    await expect(connectPropertyToChannex(db, fakeChannexClient().client, 1, { mode: "link", channex_property_id: "cx-9", channex_room_type_id: "r", channex_rate_plan_id: "t" } as never, admin, {})).rejects.toMatchObject({ code: "already_connected", status: 409 });
  });

  it("sync_error property is already connected", async () => {
    const { db } = makeDb(() => [propertyRow({ connection_status: "sync_error", channex_property_id: "cx-1", channex_room_type_id: "r", channex_rate_plan_id: "t" })]);
    await expect(connectPropertyToChannex(db, fakeChannexClient().client, 1, { mode: "link", channex_property_id: "cx-2", channex_room_type_id: "r2", channex_rate_plan_id: "t2" } as never, admin, {})).rejects.toMatchObject({ code: "already_connected", status: 409 });
  });
});

describe("registerPropertyWebhook", () => {
  it("refuses unconnected properties", async () => {
    const { db } = makeDb(() => [propertyRow()]);
    await expect(registerPropertyWebhook(db, fakeChannexClient().client, 1, { callback_url: "https://example.com/hook" }, admin, "s3cret")).rejects.toMatchObject({ code: "property_not_connected", status: 422 });
  });

  it("registers the webhook for a sync_error property and keeps the secret out of events and audit", async () => {
    const { db, calls } = makeDb((text) => {
      if (text.includes("FROM staycrew.properties p")) return [propertyRow({ connection_status: "sync_error", channex_property_id: "cx-1", channex_room_type_id: "r", channex_rate_plan_id: "t" })];
      if (text.includes("INSERT INTO staycrew.cm_events")) return [{ id: 5 }];
      return [];
    });
    const { client, calls: clientCalls } = fakeChannexClient();
    const audit = captureAudit();
    try {
      const result = await registerPropertyWebhook(db, client, 1, { callback_url: "https://example.com/hook" }, admin, "s3cret");
      expect(result).toEqual({ webhook_id: "wh-1" });
      expect(clientCalls[0]?.args).toMatchObject({ channex_property_id: "cx-1", secret: "s3cret" });
      assertSecretAbsent("s3cret", calls, audit.lines);
      expect(audit.lines.join(" ")).toContain("register-webhook");
    } finally {
      audit.restore();
    }
  });
});

describe("createPropertyIframeToken", () => {
  it("refuses unconnected properties", async () => {
    const { db } = makeDb(() => [propertyRow()]);
    await expect(createPropertyIframeToken(db, fakeChannexClient().client, 1, admin)).rejects.toMatchObject({ code: "property_not_connected", status: 422 });
  });

  it("mints the iframe token for a sync_error property without the token in events or audit", async () => {
    const { db, calls } = makeDb((text) => {
      if (text.includes("FROM staycrew.properties p")) return [propertyRow({ connection_status: "sync_error", channex_property_id: "cx-1", channex_room_type_id: "r", channex_rate_plan_id: "t" })];
      if (text.includes("INSERT INTO staycrew.cm_events")) return [{ id: 5 }];
      return [];
    });
    const { client, calls: clientCalls } = fakeChannexClient();
    const audit = captureAudit();
    try {
      const result = await createPropertyIframeToken(db, client, 1, admin);
      expect(result.iframe_url).toContain("oauth_session_key=tok-1");
      expect(result.iframe_url).toContain("property_id=cx-1");
      expect(clientCalls[0]?.args).toMatchObject({ channex_property_id: "cx-1", username: "ad" });
      assertSecretAbsent("tok-1", calls, audit.lines);
      expect(audit.lines.join(" ")).toContain("iframe-token");
    } finally {
      audit.restore();
    }
  });
});

describe("resyncPropertyAri", () => {
  it("refuses unconnected properties", async () => {
    const { db } = makeDb(() => [propertyRow()]);
    await expect(resyncPropertyAri(db, fakeChannexClient().client, 1, admin)).rejects.toMatchObject({ code: "property_not_connected", status: 422 });
  });

  it("runs the 365-day resync for a sync_error property", async () => {
    const { db } = makeDb((text) => {
      if (text.includes("FROM staycrew.properties p")) return [propertyRow({ connection_status: "sync_error", channex_property_id: "cx-1", channex_room_type_id: "r", channex_rate_plan_id: "t" })];
      if (text.includes("INSERT INTO staycrew.cm_events")) return [{ id: 5 }];
      return [];
    });
    const { client, calls } = fakeChannexClient();
    const audit = captureAudit();
    try {
      const result = await resyncPropertyAri(db, client, 1, admin);
      expect(result).toEqual({ property_id: 1, sync_pending: false });
      expect(calls.map((call) => call.method)).toContain("pushAvailability");
      expect(calls.map((call) => call.method)).toContain("pushRestrictions");
      expect(audit.lines.join(" ")).toContain("resync");
    } finally {
      audit.restore();
    }
  });
});

describe("pushFullAri", () => {
  function dbWithPropertyRow() {
    return makeDb((text) => {
      if (text.includes("FROM staycrew.properties p")) return [propertyRow({ connection_status: "sync_error", channex_property_id: "cx-1", channex_room_type_id: "r", channex_rate_plan_id: "t" })];
      return [];
    });
  }

  it("refuses unconnected properties", async () => {
    const { db } = makeDb(() => [propertyRow()]);
    await expect(pushFullAri(db, fakeChannexClient().client, 1)).rejects.toMatchObject({ code: "property_not_connected", status: 422 });
  });

  it("pushes the 365-day batches for a sync_error property", async () => {
    const { db } = dbWithPropertyRow();
    const { client, calls } = fakeChannexClient();
    await pushFullAri(db, client, 1);
    expect(calls.map((call) => call.method)).toContain("pushAvailability");
    expect(calls.map((call) => call.method)).toContain("pushRestrictions");
  });
});
