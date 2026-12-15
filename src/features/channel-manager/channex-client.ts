// The Channex port (system-design.md §3, NFR-01..NFR-03). Operations talk to the
// `ChannexClient` interface only. `HttpChannexClient` calls the Channex REST API
// with the server-only `user-api-key`; `InMemoryChannexClient` is a
// deterministic test double. Neither ever puts the key in an error or a log.

import type { AvailabilityRange, RestrictionRange } from "./availability.ts";

export const DEFAULT_CHANNEX_BASE_URL = "https://staging.channex.io/api/v1";
export const DEFAULT_CHANNEX_APP_URL = "https://staging.channex.io";

export type RevisionStatus = "new" | "modified" | "cancelled";

/** One booking revision, normalised from the Channex feed. Guest contact and
 * notes may be Channex's `***` mask when the revision was already acknowledged. */
export type BookingRevision = {
  revision_id: string;
  booking_id: string;
  channex_property_id: string;
  status: RevisionStatus;
  ota_name: string;
  ota_reservation_code: string | null;
  check_in_date: string;
  check_out_date: string;
  arrival_hour: string | null;
  guest_name: string;
  guest_email: string | null;
  guest_phone: string | null;
  adults: number;
  children: number;
  total_amount: number;
  currency: string;
  nightly_rates: { date: string; amount: number }[];
  notes: string | null;
  revision_updated_at: string | null;
};

export type CreatedProperty = { channex_property_id: string; channex_room_type_id: string; channex_rate_plan_id: string };

export interface ChannexClient {
  /** The web origin used to build the OTA mapping iframe address. */
  readonly appUrl: string;
  createProperty(input: { title: string; currency: string; timezone: string; address?: string | null }): Promise<CreatedProperty>;
  pushAvailability(ranges: readonly (AvailabilityRange & { channex_property_id: string; channex_room_type_id: string })[]): Promise<void>;
  pushRestrictions(ranges: readonly (RestrictionRange & { channex_property_id: string; channex_rate_plan_id: string })[]): Promise<void>;
  fetchRevisionFeed(): Promise<BookingRevision[]>;
  ackRevision(revisionId: string): Promise<void>;
  createOneTimeToken(input: { channex_property_id: string; username: string }): Promise<string>;
  registerWebhook(input: { channex_property_id: string; callback_url: string; secret: string }): Promise<{ webhook_id: string }>;
}

/** A refusal or failure from Channex. The message is safe to store and show. */
export class ChannexUpstreamError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "ChannexUpstreamError";
    this.status = status;
  }
}

export function isChannexUpstreamError(error: unknown): error is ChannexUpstreamError {
  return error instanceof ChannexUpstreamError;
}

/** The text kept in `last_error`: no secret, one line, at most 300 characters. */
export function sanitizeUpstreamMessage(error: unknown, secrets: readonly string[] = []): string {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) if (secret) text = text.split(secret).join("[redacted]");
  return text.replace(/\s+/g, " ").trim().slice(0, 300) || "Channex request failed";
}

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

type FetchLike = typeof fetch;
type Json = Record<string, unknown>;

export type HttpChannexClientOptions = {
  apiKey: string;
  baseUrl?: string;
  appUrl?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
};

function asRecord(value: unknown): Json {
  return value && typeof value === "object" ? (value as Json) : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Maps one Channex feed entry to a BookingRevision. Returns null when it lacks
 * the identifiers or dates the sync cannot work without. */
export function parseRevision(entry: unknown): BookingRevision | null {
  const record = asRecord(entry);
  const attributes = asRecord(record.attributes);
  const customer = asRecord(attributes.customer);
  const occupancy = asRecord(attributes.occupancy);
  const rooms = Array.isArray(attributes.rooms) ? attributes.rooms : [];
  const days = asRecord(asRecord(rooms[0]).days);
  const status = text(attributes.status);
  const revisionId = text(record.id);
  const bookingId = text(attributes.booking_id);
  const propertyId = text(attributes.property_id);
  const arrival = text(attributes.arrival_date);
  const departure = text(attributes.departure_date);
  if (!revisionId || !bookingId || !propertyId || !arrival || !departure) return null;
  if (status !== "new" && status !== "modified" && status !== "cancelled") return null;
  const name = [text(customer.name), text(customer.surname)].filter(Boolean).join(" ");
  return {
    revision_id: revisionId,
    booking_id: bookingId,
    channex_property_id: propertyId,
    status,
    ota_name: text(attributes.ota_name) ?? "Unknown OTA",
    ota_reservation_code: text(attributes.ota_reservation_code),
    check_in_date: arrival,
    check_out_date: departure,
    arrival_hour: text(attributes.arrival_hour),
    guest_name: name || "Guest",
    guest_email: text(customer.mail),
    guest_phone: text(customer.phone),
    adults: Math.round(num(occupancy.adults)) || 1,
    children: Math.round(num(occupancy.children)),
    total_amount: num(attributes.amount),
    currency: text(attributes.currency) ?? "AUD",
    nightly_rates: Object.entries(days).map(([date, amount]) => ({ date, amount: num(amount) })).sort((a, b) => a.date.localeCompare(b.date)),
    notes: text(attributes.notes),
    revision_updated_at: text(attributes.updated_at) ?? text(attributes.inserted_at),
  };
}

export class HttpChannexClient implements ChannexClient {
  readonly appUrl: string;
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: FetchLike;
  readonly #timeoutMs: number;

  constructor(options: HttpChannexClientOptions) {
    this.#apiKey = options.apiKey;
    this.#baseUrl = (options.baseUrl ?? DEFAULT_CHANNEX_BASE_URL).replace(/\/+$/, "");
    this.appUrl = (options.appUrl ?? DEFAULT_CHANNEX_APP_URL).replace(/\/+$/, "");
    this.#fetch = options.fetch ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? 15_000;
  }

  async #request(method: "GET" | "POST", path: string, body?: unknown): Promise<Json> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers: { "user-api-key": this.#apiKey, "content-type": "application/json", accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new ChannexUpstreamError(timedOut ? "Channex did not answer in time" : "Channex could not be reached");
    }
    let payload: Json = {};
    try {
      payload = asRecord(await response.json());
    } catch {
      payload = {};
    }
    if (!response.ok) {
      const errors = asRecord(payload.errors);
      const detail = text(asRecord(payload.error).message) ?? text(payload.message) ?? (Object.keys(errors).length > 0 ? JSON.stringify(errors) : null);
      throw new ChannexUpstreamError(
        sanitizeUpstreamMessage(`Channex returned ${response.status}${detail ? `: ${detail}` : ""}`, [this.#apiKey]),
        response.status,
      );
    }
    return payload;
  }

  #id(payload: Json, what: string): string {
    const id = text(asRecord(payload.data).id);
    if (!id) throw new ChannexUpstreamError(`Channex did not return a ${what} id`);
    return id;
  }

  async createProperty(input: { title: string; currency: string; timezone: string; address?: string | null }): Promise<CreatedProperty> {
    const property = await this.#request("POST", "/properties", {
      property: { title: input.title, currency: input.currency, timezone: input.timezone, ...(input.address ? { address: input.address } : {}) },
    });
    const propertyId = this.#id(property, "property");
    const roomType = await this.#request("POST", "/room_types", {
      room_type: {
        property_id: propertyId, title: input.title, count_of_rooms: 1,
        occ_adults: 2, occ_children: 0, occ_infants: 0, default_occupancy: 2, room_kind: "room",
      },
    });
    const roomTypeId = this.#id(roomType, "room type");
    const ratePlan = await this.#request("POST", "/rate_plans", {
      rate_plan: {
        property_id: propertyId, room_type_id: roomTypeId, title: "Standard", currency: input.currency,
        sell_mode: "per_room", rate_mode: "manual", options: [{ occupancy: 2, is_primary: true, rate: 0 }],
      },
    });
    return { channex_property_id: propertyId, channex_room_type_id: roomTypeId, channex_rate_plan_id: this.#id(ratePlan, "rate plan") };
  }

  async pushAvailability(ranges: readonly (AvailabilityRange & { channex_property_id: string; channex_room_type_id: string })[]): Promise<void> {
    if (ranges.length === 0) return;
    await this.#request("POST", "/availability", {
      values: ranges.map((range) => ({
        property_id: range.channex_property_id, room_type_id: range.channex_room_type_id,
        date_from: range.date_from, date_to: range.date_to, availability: range.availability,
      })),
    });
  }

  async pushRestrictions(ranges: readonly (RestrictionRange & { channex_property_id: string; channex_rate_plan_id: string })[]): Promise<void> {
    if (ranges.length === 0) return;
    await this.#request("POST", "/restrictions", {
      values: ranges.map((range) => ({
        property_id: range.channex_property_id, rate_plan_id: range.channex_rate_plan_id,
        date_from: range.date_from, date_to: range.date_to, rate: range.rate,
        min_stay_arrival: range.min_stay_arrival, stop_sell: range.stop_sell,
      })),
    });
  }

  async fetchRevisionFeed(): Promise<BookingRevision[]> {
    const payload = await this.#request("GET", "/booking_revisions/feed");
    const data = Array.isArray(payload.data) ? payload.data : [];
    return data.map(parseRevision).filter((revision): revision is BookingRevision => revision !== null);
  }

  async ackRevision(revisionId: string): Promise<void> {
    await this.#request("POST", `/booking_revisions/${encodeURIComponent(revisionId)}/ack`);
  }

  async createOneTimeToken(input: { channex_property_id: string; username: string }): Promise<string> {
    const payload = await this.#request("POST", "/auth/one_time_token", {
      one_time_token: { property_id: input.channex_property_id, username: input.username },
    });
    const token = text(asRecord(payload.data).token) ?? text(payload.token);
    if (!token) throw new ChannexUpstreamError("Channex did not return a one-time token");
    return token;
  }

  async registerWebhook(input: { channex_property_id: string; callback_url: string; secret: string }): Promise<{ webhook_id: string }> {
    const payload = await this.#request("POST", "/webhooks", {
      webhook: {
        property_id: input.channex_property_id, callback_url: input.callback_url, event_mask: "booking",
        request_params: {}, headers: { "x-channex-webhook-secret": input.secret }, is_active: true, send_data: false,
      },
    });
    return { webhook_id: this.#id(payload, "webhook") };
  }
}

// ---------------------------------------------------------------------------
// In-memory test double
// ---------------------------------------------------------------------------

export type ChannexCall = { method: string; args: unknown };

/** Deterministic stand-in for Channex. It records every call in order, serves a
 * queue of revisions as the feed until each is acknowledged, and can be told to
 * fail the next calls so retry paths are testable. */
export class InMemoryChannexClient implements ChannexClient {
  readonly appUrl: string;
  readonly calls: ChannexCall[] = [];
  readonly acked: string[] = [];
  readonly #pending: BookingRevision[] = [];
  readonly #failures = new Map<string, number>();
  #counter = 0;

  constructor(appUrl: string = DEFAULT_CHANNEX_APP_URL) {
    this.appUrl = appUrl.replace(/\/+$/, "");
  }

  queueRevision(revision: BookingRevision): void {
    this.#pending.push(revision);
  }

  /** Fail the next `times` calls to `method` with a Channex error. */
  failNext(method: string, times = 1, message = "Channex returned 503"): void {
    this.#failures.set(method, times);
    this.#failureMessages.set(method, message);
  }
  readonly #failureMessages = new Map<string, string>();

  callsTo(method: string): ChannexCall[] {
    return this.calls.filter((call) => call.method === method);
  }

  #record(method: string, args: unknown): void {
    this.calls.push({ method, args });
    const left = this.#failures.get(method) ?? 0;
    if (left > 0) {
      this.#failures.set(method, left - 1);
      throw new ChannexUpstreamError(this.#failureMessages.get(method) ?? "Channex returned 503", 503);
    }
  }

  #next(prefix: string): string {
    this.#counter += 1;
    return `${prefix}-${this.#counter}`;
  }

  async createProperty(input: { title: string; currency: string; timezone: string; address?: string | null }): Promise<CreatedProperty> {
    this.#record("createProperty", input);
    return {
      channex_property_id: this.#next("cx-property"),
      channex_room_type_id: this.#next("cx-room-type"),
      channex_rate_plan_id: this.#next("cx-rate-plan"),
    };
  }

  async pushAvailability(ranges: readonly (AvailabilityRange & { channex_property_id: string; channex_room_type_id: string })[]): Promise<void> {
    this.#record("pushAvailability", ranges);
  }

  async pushRestrictions(ranges: readonly (RestrictionRange & { channex_property_id: string; channex_rate_plan_id: string })[]): Promise<void> {
    this.#record("pushRestrictions", ranges);
  }

  async fetchRevisionFeed(): Promise<BookingRevision[]> {
    this.#record("fetchRevisionFeed", null);
    return this.#pending.filter((revision) => !this.acked.includes(revision.revision_id)).map((revision) => ({ ...revision }));
  }

  async ackRevision(revisionId: string): Promise<void> {
    this.#record("ackRevision", revisionId);
    if (!this.acked.includes(revisionId)) this.acked.push(revisionId);
  }

  async createOneTimeToken(input: { channex_property_id: string; username: string }): Promise<string> {
    this.#record("createOneTimeToken", input);
    return this.#next("cx-token");
  }

  async registerWebhook(input: { channex_property_id: string; callback_url: string; secret: string }): Promise<{ webhook_id: string }> {
    // The shared secret is a credential: keep it out of the recorded call.
    this.#record("registerWebhook", { channex_property_id: input.channex_property_id, callback_url: input.callback_url });
    return { webhook_id: this.#next("cx-webhook") };
  }
}

/** The OTA mapping iframe address (system-design §6.1.4). The Channex API key
 * is never part of it; only the short-lived one-time token is. */
export function buildIframeUrl(appUrl: string, token: string, channexPropertyId: string): string {
  const params = new URLSearchParams({
    oauth_session_key: token,
    app_mode: "headless",
    redirect_to: "/channels",
    property_id: channexPropertyId,
  });
  return `${appUrl.replace(/\/+$/, "")}/auth/exchange?${params.toString()}`;
}
