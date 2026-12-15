import { describe, expect, it } from "vitest";
import {
  buildIframeUrl,
  ChannexUpstreamError,
  HttpChannexClient,
  InMemoryChannexClient,
  parseRevision,
  sanitizeUpstreamMessage,
  type BookingRevision,
} from "./channex-client.ts";

type Recorded = { url: string; init: RequestInit };

function fakeFetch(responses: { status?: number; body?: unknown }[], log: Recorded[]): typeof fetch {
  let index = 0;
  return (async (url: string | URL | Request, init?: RequestInit) => {
    log.push({ url: String(url), init: init ?? {} });
    const next = responses[index] ?? responses[responses.length - 1];
    index += 1;
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

const feedEntry = {
  id: "rev-1",
  attributes: {
    booking_id: "bk-1", property_id: "cx-p", status: "new", ota_name: "Trip.com", ota_reservation_code: "TRP-884120",
    arrival_date: "2026-12-18", departure_date: "2026-12-21", arrival_hour: "15:00", amount: "585.00", currency: "AUD",
    customer: { name: "Liam", surname: "Chen", mail: "liam.chen@example.com", phone: "+00 000 000 000" },
    occupancy: { adults: 2, children: 0 }, notes: "Late arrival",
    rooms: [{ days: { "2026-12-19": "195.00", "2026-12-18": "195.00", "2026-12-20": "195.00" } }],
    updated_at: "2026-12-15T09:41:00Z",
  },
};

describe("parseRevision", () => {
  it("maps a Channex feed entry and sorts the nightly rates", () => {
    expect(parseRevision(feedEntry)).toMatchObject({
      revision_id: "rev-1", booking_id: "bk-1", channex_property_id: "cx-p", status: "new",
      ota_name: "Trip.com", ota_reservation_code: "TRP-884120", check_in_date: "2026-12-18", check_out_date: "2026-12-21",
      guest_name: "Liam Chen", guest_email: "liam.chen@example.com", adults: 2, total_amount: 585, currency: "AUD",
      nightly_rates: [
        { date: "2026-12-18", amount: 195 }, { date: "2026-12-19", amount: 195 }, { date: "2026-12-20", amount: 195 },
      ],
    });
  });

  it("drops entries without identifiers, dates or a known status", () => {
    expect(parseRevision({ id: "x", attributes: {} })).toBeNull();
    expect(parseRevision({ ...feedEntry, attributes: { ...feedEntry.attributes, status: "pending" } })).toBeNull();
    expect(parseRevision(null)).toBeNull();
  });
});

describe("HttpChannexClient", () => {
  const options = { apiKey: "key-123", baseUrl: "https://staging.channex.io/api/v1/", appUrl: "https://staging.channex.io/" };

  it("creates a property, a single-unit room type and a rate plan with the api key header", async () => {
    const log: Recorded[] = [];
    const client = new HttpChannexClient({ ...options, fetch: fakeFetch([
      { body: { data: { id: "p1" } } }, { body: { data: { id: "r1" } } }, { body: { data: { id: "t1" } } },
    ], log) });
    expect(await client.createProperty({ title: "Bondi Loft 4", currency: "AUD", timezone: "Australia/Sydney" })).toEqual({
      channex_property_id: "p1", channex_room_type_id: "r1", channex_rate_plan_id: "t1",
    });
    expect(log.map((entry) => entry.url)).toEqual([
      "https://staging.channex.io/api/v1/properties",
      "https://staging.channex.io/api/v1/room_types",
      "https://staging.channex.io/api/v1/rate_plans",
    ]);
    expect((log[0].init.headers as Record<string, string>)["user-api-key"]).toBe("key-123");
    expect(JSON.parse(String(log[1].init.body)).room_type).toMatchObject({ count_of_rooms: 1, property_id: "p1" });
    expect(JSON.parse(String(log[2].init.body)).rate_plan).toMatchObject({ property_id: "p1", room_type_id: "r1", sell_mode: "per_room" });
  });

  it("sends availability and restrictions as one batched call each and skips empty batches", async () => {
    const log: Recorded[] = [];
    const client = new HttpChannexClient({ ...options, fetch: fakeFetch([{}], log) });
    await client.pushAvailability([
      { channex_property_id: "p", channex_room_type_id: "r", date_from: "2026-12-18", date_to: "2026-12-20", availability: 0 },
      { channex_property_id: "p", channex_room_type_id: "r", date_from: "2026-12-21", date_to: "2026-12-31", availability: 1 },
    ]);
    await client.pushRestrictions([
      { channex_property_id: "p", channex_rate_plan_id: "t", date_from: "2026-12-24", date_to: "2026-12-31", rate: "240.00", min_stay_arrival: 2, stop_sell: false },
    ]);
    await client.pushAvailability([]);
    expect(log).toHaveLength(2);
    expect(JSON.parse(String(log[0].init.body)).values).toHaveLength(2);
    expect(log[1].url).toBe("https://staging.channex.io/api/v1/restrictions");
    expect(JSON.parse(String(log[1].init.body)).values[0]).toMatchObject({ rate: "240.00", min_stay_arrival: 2, stop_sell: false });
  });

  it("reads the feed, acknowledges a revision and mints a token", async () => {
    const log: Recorded[] = [];
    const client = new HttpChannexClient({ ...options, fetch: fakeFetch([
      { body: { data: [feedEntry, { id: "bad", attributes: {} }] } }, {}, { body: { data: { token: "tok-1" } } },
    ], log) });
    expect((await client.fetchRevisionFeed()).map((revision) => revision.revision_id)).toEqual(["rev-1"]);
    await client.ackRevision("rev/1");
    expect(log[1].url).toBe("https://staging.channex.io/api/v1/booking_revisions/rev%2F1/ack");
    expect(await client.createOneTimeToken({ channex_property_id: "p", username: "ad" })).toBe("tok-1");
    expect(JSON.parse(String(log[2].init.body))).toEqual({ one_time_token: { property_id: "p", username: "ad" } });
  });

  it("turns an error response into a sanitized upstream error without the key", async () => {
    const client = new HttpChannexClient({ ...options, fetch: fakeFetch([{ status: 422, body: { message: "bad key-123 value" } }], []) });
    await expect(client.pushAvailability([
      { channex_property_id: "p", channex_room_type_id: "r", date_from: "2026-12-18", date_to: "2026-12-18", availability: 1 },
    ])).rejects.toMatchObject({ name: "ChannexUpstreamError", status: 422, message: "Channex returned 422: bad [redacted] value" });
  });

  it("reports a network failure and a timeout without leaking details", async () => {
    const failing = (async () => { throw new Error("connect ECONNREFUSED key-123"); }) as unknown as typeof fetch;
    const client = new HttpChannexClient({ ...options, fetch: failing });
    await expect(client.fetchRevisionFeed()).rejects.toThrow("Channex could not be reached");
    const timeout = (async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }) as unknown as typeof fetch;
    await expect(new HttpChannexClient({ ...options, fetch: timeout }).fetchRevisionFeed()).rejects.toThrow("did not answer in time");
  });

  it("registers a webhook and does not return the secret", async () => {
    const log: Recorded[] = [];
    const client = new HttpChannexClient({ ...options, fetch: fakeFetch([{ body: { data: { id: "wh-1" } } }], log) });
    const result = await client.registerWebhook({ channex_property_id: "p", callback_url: "https://app.example.com/api/webhooks/channex", secret: "hook-secret" });
    expect(result).toEqual({ webhook_id: "wh-1" });
    expect(JSON.parse(String(log[0].init.body)).webhook.headers).toEqual({ "x-channex-webhook-secret": "hook-secret" });
  });
});

describe("InMemoryChannexClient", () => {
  const revision: BookingRevision = {
    revision_id: "rev-1", booking_id: "bk-1", channex_property_id: "cx-property-1", status: "new", ota_name: "Trip.com",
    ota_reservation_code: "TRP-884120", check_in_date: "2026-12-18", check_out_date: "2026-12-21", arrival_hour: null,
    guest_name: "Liam Chen", guest_email: null, guest_phone: null, adults: 2, children: 0, total_amount: 585, currency: "AUD",
    nightly_rates: [], notes: null, revision_updated_at: null,
  };

  it("hands out stable ids and records calls in order", async () => {
    const client = new InMemoryChannexClient();
    expect(await client.createProperty({ title: "A", currency: "AUD", timezone: "UTC" })).toEqual({
      channex_property_id: "cx-property-1", channex_room_type_id: "cx-room-type-2", channex_rate_plan_id: "cx-rate-plan-3",
    });
    await client.pushAvailability([]);
    expect(client.calls.map((call) => call.method)).toEqual(["createProperty", "pushAvailability"]);
  });

  it("serves a revision until it is acknowledged", async () => {
    const client = new InMemoryChannexClient();
    client.queueRevision(revision);
    expect(await client.fetchRevisionFeed()).toHaveLength(1);
    await client.ackRevision("rev-1");
    expect(await client.fetchRevisionFeed()).toHaveLength(0);
    expect(client.acked).toEqual(["rev-1"]);
  });

  it("fails the next calls on request, then recovers", async () => {
    const client = new InMemoryChannexClient();
    client.failNext("pushAvailability", 2);
    await expect(client.pushAvailability([])).rejects.toBeInstanceOf(ChannexUpstreamError);
    await expect(client.pushAvailability([])).rejects.toBeInstanceOf(ChannexUpstreamError);
    await expect(client.pushAvailability([])).resolves.toBeUndefined();
    expect(client.callsTo("pushAvailability")).toHaveLength(3);
  });

  it("keeps the webhook secret out of the recorded call", async () => {
    const client = new InMemoryChannexClient();
    await client.registerWebhook({ channex_property_id: "p", callback_url: "https://x.example/hook", secret: "hook-secret" });
    expect(JSON.stringify(client.calls)).not.toContain("hook-secret");
  });
});

describe("helpers", () => {
  it("builds the iframe address from the token and never the api key", () => {
    const url = new URL(buildIframeUrl("https://staging.channex.io/", "tok-1", "cx-p"));
    expect(url.origin + url.pathname).toBe("https://staging.channex.io/auth/exchange");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      oauth_session_key: "tok-1", app_mode: "headless", redirect_to: "/channels", property_id: "cx-p",
    });
  });

  it("sanitizes error text", () => {
    expect(sanitizeUpstreamMessage(new Error("  line one\nline two  secret-1  "), ["secret-1"])).toBe("line one line two [redacted]");
    expect(sanitizeUpstreamMessage(new Error("x".repeat(500))).length).toBe(300);
    expect(sanitizeUpstreamMessage("")).toBe("Channex request failed");
  });
});
