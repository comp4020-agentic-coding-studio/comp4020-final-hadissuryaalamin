import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import type { ChannelManagerActor } from "../../src/features/channel-manager/types.ts";
import {
  connectPropertyToChannex,
  createPropertyIframeToken,
  listChannelProperties,
  registerPropertyWebhook,
  resyncPropertyAri,
  updatePropertySettings,
} from "../../src/features/channel-manager/properties.ts";
import type { ChannexClient } from "../../src/features/channel-manager/channex-client.ts";
import { InMemoryChannexClient } from "../../src/features/channel-manager/channex-client.ts";
import { createChannelManagerFixture } from "./channel-manager-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createChannelManagerFixture(owner);

let admin: ChannelManagerActor;

beforeAll(async () => {
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1")]);
});

beforeEach(async () => {
  await fixture.reset();
  const userId = await fixture.user("admin");
  const row = (await owner.query<{ username: string }>(
    "SELECT username FROM staycrew.users WHERE id = $1", [userId],
  )).rows[0];
  admin = { userId, username: row.username, role: "admin", via: "web" };
});

afterAll(async () => {
  await fixture.reset();
  await Promise.all([owner.close(), runtime.close()]);
});

async function propertyRow(propertyId: number) {
  return (await owner.query(
    `SELECT * FROM staycrew.cm_properties WHERE property_id = $1`, [propertyId],
  )).rows[0];
}

async function eventActions(): Promise<string[]> {
  const rows = (await owner.query("SELECT action FROM staycrew.cm_events ORDER BY id")).rows;
  return rows.map((row) => row.action as string);
}

describe("Channel Manager properties: list", () => {
  it("shows schema defaults for a property without a cm_properties row", async () => {
    const propertyId = await fixture.property();
    const { properties } = await listChannelProperties(runtime, admin);
    const listed = properties.find((p) => p.property_id === propertyId);
    expect(listed).toMatchObject({
      property_id: propertyId,
      currency: "AUD",
      timezone: "Australia/Sydney",
      base_rate: 150,
      default_min_stay: 1,
      check_in_time: "15:00",
      check_out_time: "10:00",
      channex_property_id: null,
      connection_status: "not_connected",
      ari_sync_pending: false,
      last_synced_at: null,
      last_error: null,
    });
  });

  it("shows a configured property with its values", async () => {
    const propertyId = await fixture.configuredProperty({
      currency: "USD", base_rate: 200, default_min_stay: 5,
      check_in_time: "09:00", check_out_time: "18:00",
      connection_status: "sync_error", ari_sync_pending: true, last_error: "boom",
      channex_property_id: "cx-1", channex_room_type_id: "rt-1", channex_rate_plan_id: "rp-1",
    });
    const { properties } = await listChannelProperties(runtime, admin);
    const listed = properties.find((p) => p.property_id === propertyId);
    expect(listed).toMatchObject({
      property_id: propertyId,
      currency: "USD",
      base_rate: 200,
      default_min_stay: 5,
      check_in_time: "09:00",
      check_out_time: "18:00",
      connection_status: "sync_error",
      ari_sync_pending: true,
      last_error: "boom",
    });
  });
});

describe("Channel Manager properties: settings", () => {
  it("creates the cm_properties row with defaults for fields not given", async () => {
    const propertyId = await fixture.property();
    await updatePropertySettings(runtime, propertyId, { base_rate: 200 }, admin);
    const row = await propertyRow(propertyId);
    expect(row).toMatchObject({
      property_id: propertyId,
      currency: "AUD",
      timezone: "Australia/Sydney",
      base_rate: 200,
      default_min_stay: 1,
      check_in_time: "15:00",
      check_out_time: "10:00",
      connection_status: "not_connected",
    });
    expect((await eventActions())).toContain("update-property-settings");
  });

  it("updates an existing row and keeps the other fields", async () => {
    const propertyId = await fixture.configuredProperty({ base_rate: 150, default_min_stay: 3 });
    await updatePropertySettings(runtime, propertyId, { base_rate: 250, currency: "EUR" }, admin);
    const row = await propertyRow(propertyId);
    expect(row.base_rate).toBe(250);
    expect(row.currency).toBe("EUR");
    expect(row.default_min_stay).toBe(3);
  });

  it("gives property_not_found for an unknown property", async () => {
    await expect(updatePropertySettings(runtime, 999999, { base_rate: 200 }, admin))
      .rejects.toMatchObject({ code: "property_not_found", status: 404 });
  });
});

describe("Channel Manager properties: connect", () => {
  it("create mode calls createProperty once, stores the ids, status connected and pushes compacted batches", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    const result = await connectPropertyToChannex(runtime, client, propertyId, { mode: "create" }, admin, {});
    expect(result).toEqual({ property_id: propertyId, sync_pending: false });
    expect(client.callsTo("createProperty")).toHaveLength(1);
    const row = await propertyRow(propertyId);
    expect(row.channex_property_id).toBeTruthy();
    expect(row.channex_room_type_id).toBeTruthy();
    expect(row.channex_rate_plan_id).toBeTruthy();
    expect(row.connection_status).toBe("connected");
    const availability = client.callsTo("pushAvailability");
    const restrictions = client.callsTo("pushRestrictions");
    expect(availability).toHaveLength(1);
    expect(restrictions).toHaveLength(1);
    expect(availability[0].args).toHaveLength(1);
    expect(restrictions[0].args).toHaveLength(1);
    expect((await eventActions())).toContain("connect-property");
  });

  it("link mode stores the given ids without createProperty", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    await connectPropertyToChannex(runtime, client, propertyId, {
      mode: "link", channex_property_id: "cx-1", channex_room_type_id: "rt-1", channex_rate_plan_id: "rp-1",
    }, admin, {});
    expect(client.callsTo("createProperty")).toHaveLength(0);
    const row = await propertyRow(propertyId);
    expect(row.channex_property_id).toBe("cx-1");
    expect(row.channex_room_type_id).toBe("rt-1");
    expect(row.channex_rate_plan_id).toBe("rp-1");
    expect(row.connection_status).toBe("connected");
  });

  it("refuses a second property trying the same channex_property_id", async () => {
    const firstId = await fixture.property();
    const secondId = await fixture.property();
    const client = new InMemoryChannexClient();
    await connectPropertyToChannex(runtime, client, firstId, { mode: "create" }, admin, {});
    await expect(connectPropertyToChannex(runtime, client, secondId, {
      mode: "link", channex_property_id: "cx-property-1", channex_room_type_id: "rt-x", channex_rate_plan_id: "rp-x",
    }, admin, {})).rejects.toMatchObject({ code: "already_connected", status: 409 });
    const first = await propertyRow(firstId);
    expect(first.channex_property_id).toBe("cx-property-1");
  });

  it("refuses connecting twice and calls createProperty only once", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    await connectPropertyToChannex(runtime, client, propertyId, { mode: "create" }, admin, {});
    await expect(connectPropertyToChannex(runtime, client, propertyId, { mode: "create" }, admin, {}))
      .rejects.toMatchObject({ code: "already_connected", status: 409 });
    expect(client.callsTo("createProperty")).toHaveLength(1);
  });

  it("keeps the property linked with sync_error when the initial push fails", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    client.failNext("pushAvailability", 1);
    const result = await connectPropertyToChannex(runtime, client, propertyId, { mode: "create" }, admin, {});
    expect(result).toEqual({ property_id: propertyId, sync_pending: true });
    const row = await propertyRow(propertyId);
    expect(row.connection_status).toBe("sync_error");
    expect(row.ari_sync_pending).toBe(true);
    expect(row.last_error).toContain("Channex returned 503");
    expect(row.last_error).not.toContain("secret");
  });
});

describe("Channel Manager properties: webhook, iframe token, resync", () => {
  it("registers the webhook and never stores the secret in cm_events", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    await connectPropertyToChannex(runtime, client, propertyId, { mode: "create" }, admin, {});
    const result = await registerPropertyWebhook(runtime, client, propertyId, { callback_url: "https://example.com/hook" }, admin, "whsec");
    expect(result.webhook_id).toMatch(/^cx-webhook-\d+$/);
    const row = await propertyRow(propertyId);
    expect(row.channex_webhook_id).toBe(result.webhook_id);
    const events = (await owner.query("SELECT detail FROM staycrew.cm_events WHERE action = 'register-webhook'")).rows;
    expect(JSON.stringify(events)).not.toContain("whsec");
  });

  it("refuses the webhook for an unconnected property", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    await expect(registerPropertyWebhook(runtime, client, propertyId, { callback_url: "https://example.com/hook" }, admin, "whsec"))
      .rejects.toMatchObject({ code: "property_not_connected", status: 422 });
  });

  it("mints an iframe token containing the token but never the API key", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    await connectPropertyToChannex(runtime, client, propertyId, { mode: "create" }, admin, {});
    const result = await createPropertyIframeToken(runtime, client, propertyId, admin);
    expect(result.iframe_url).toMatch(/oauth_session_key=cx-token-\d+/);
    expect(result.iframe_url).toContain("property_id=cx-property-1");
    expect(result.iframe_url).not.toContain("user-api-key");
    expect((await eventActions())).toContain("iframe-token");
  });

  it("refuses the iframe token for an unconnected property", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    await expect(createPropertyIframeToken(runtime, client, propertyId, admin))
      .rejects.toMatchObject({ code: "property_not_connected", status: 422 });
  });

  it("resync works for a sync_error property and clears the pending state", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    await connectPropertyToChannex(runtime, client, propertyId, { mode: "create" }, admin, {});
    await owner.query(
      "UPDATE staycrew.cm_properties SET connection_status = 'sync_error', ari_sync_pending = true, last_error = 'boom' WHERE property_id = $1",
      [propertyId],
    );
    const result = await resyncPropertyAri(runtime, client, propertyId, admin);
    expect(result).toEqual({ property_id: propertyId, sync_pending: false });
    const row = await propertyRow(propertyId);
    expect(row.connection_status).toBe("connected");
    expect(row.ari_sync_pending).toBe(false);
    expect(row.last_error).toBeNull();
    expect(row.last_synced_at).not.toBeNull();
    expect((await eventActions())).toContain("resync");
  });

  it("webhook registration and iframe token work for a sync_error property", async () => {
    const propertyId = await fixture.property();
    const client = new InMemoryChannexClient();
    await connectPropertyToChannex(runtime, client, propertyId, { mode: "create" }, admin, {});
    await owner.query(
      "UPDATE staycrew.cm_properties SET connection_status = 'sync_error' WHERE property_id = $1",
      [propertyId],
    );
    const webhook = await registerPropertyWebhook(runtime, client, propertyId, { callback_url: "https://example.com/hook" }, admin, "whsec");
    expect(webhook.webhook_id).toMatch(/^cx-webhook-\d+$/);
    const token = await createPropertyIframeToken(runtime, client, propertyId, admin);
    expect(token.iframe_url).toMatch(/oauth_session_key=cx-token-\d+/);
  });
});
