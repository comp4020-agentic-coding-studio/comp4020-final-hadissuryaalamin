// Channel Manager request schemas, actor authorization and shared JSON types
// (system-design.md §3 and §7). Every operation imports these so the routes,
// Slack and the Assistant validate and authorize in exactly one way.

import * as z from "zod";
import type { Role } from "../../db/types.ts";
import { ChannelManagerAccessError, invalidInputError } from "./errors.ts";

export const CHANNEL_MANAGER_ROLES = ["admin", "frontdesk"] as const;
export type ChannelManagerRole = (typeof CHANNEL_MANAGER_ROLES)[number];

export type ChannelManagerVia = "web" | "slack" | "assistant";
export type ChannelManagerSystemVia = "webhook" | "cron" | "system";

export type ChannelManagerActor =
  | { userId: number; username: string; role: Role; via: ChannelManagerVia }
  | { userId: null; username: "system"; role: "system"; via: ChannelManagerSystemVia };

/** Throws ChannelManagerAccessError unless this trusted actor may run the
 * operation. System actors (webhook, cron) never pass a role check; they call
 * the sync operations that explicitly accept them. */
export function authorizeChannelManagerActor(
  actor: ChannelManagerActor,
  roles: readonly ChannelManagerRole[],
): void {
  if (actor.userId === null) throw new ChannelManagerAccessError(roles);
  if (!roles.includes(actor.role as ChannelManagerRole)) throw new ChannelManagerAccessError(roles);
}

export const MAX_ARI_EDIT_DAYS = 366;
export const MAX_CALENDAR_DAYS = 62;
export const BASE_RATE_MAX = 9_999_999_999.99;

export const CONNECTION_STATUSES = ["not_connected", "connected", "sync_error"] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const BLOCK_KINDS = ["maintenance", "owner_stay", "direct_booking", "other"] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

export const BOOKING_WINDOWS = ["upcoming", "current", "checkouts", "all"] as const;
export type BookingWindow = (typeof BOOKING_WINDOWS)[number];

export const BOOKING_STATUS_FILTERS = ["confirmed", "modified", "cancelled"] as const;
export type BookingStatusFilter = (typeof BOOKING_STATUS_FILTERS)[number];

// ---------------------------------------------------------------------------
// Field schemas
// ---------------------------------------------------------------------------

export const idSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** `YYYY-MM-DD` that is also a real calendar date (no 2026-02-30). */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export const isoDateSchema = z.string().refine(isIsoDate, { message: "Use a real date as YYYY-MM-DD" });

const nonEmptyText = z.string().trim().min(1);
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const currencySchema = z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code such as AUD");
const timezoneSchema = nonEmptyText.refine((value) => {
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, { message: "Use an IANA timezone such as Australia/Sydney" });
const rateSchema = z.number().finite().gt(0).max(BASE_RATE_MAX);

function dayCount(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86_400_000);
}

export const propertySettingsInputSchema = z.object({
  currency: currencySchema.optional(),
  timezone: timezoneSchema.optional(),
  base_rate: rateSchema.optional(),
  default_min_stay: z.number().int().min(1).max(365).optional(),
  check_in_time: timeSchema.optional(),
  check_out_time: timeSchema.optional(),
}).refine((value) => Object.values(value).some((entry) => entry !== undefined), {
  message: "Send at least one setting to change",
});

const callbackUrlSchema = z.string().url().refine((value) => value.startsWith("https://"), {
  message: "The webhook callback URL must use https",
}).optional();

export const connectInputSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("create"), callback_url: callbackUrlSchema }),
  z.object({
    mode: z.literal("link"),
    channex_property_id: nonEmptyText,
    channex_room_type_id: nonEmptyText,
    channex_rate_plan_id: nonEmptyText,
    callback_url: callbackUrlSchema,
  }),
]);

export const webhookInputSchema = z.object({ callback_url: z.string().url().refine((value) => value.startsWith("https://"), {
  message: "The webhook callback URL must use https",
}) });

const blockFields = {
  start_date: isoDateSchema,
  end_date: isoDateSchema,
  kind: z.enum(BLOCK_KINDS),
  label: z.string().trim().max(120).default(""),
  notes: z.string().trim().max(1000).nullable().default(null),
};

export const blockInputSchema = z.object({ property_id: idSchema, ...blockFields }).refine(
  (value) => value.end_date > value.start_date,
  { message: "The end date must be after the start date", path: ["end_date"] },
);

export const blockUpdateInputSchema = z.object(blockFields).refine(
  (value) => value.end_date > value.start_date,
  { message: "The end date must be after the start date", path: ["end_date"] },
);

export const ariInputSchema = z.object({
  property_id: idSchema,
  start_date: isoDateSchema,
  end_date: isoDateSchema,
  rate: rateSchema.optional(),
  min_stay_arrival: z.number().int().min(1).max(365).optional(),
  stop_sell: z.boolean().optional(),
}).superRefine((value, ctx) => {
  if (value.end_date < value.start_date) {
    ctx.addIssue({ code: "custom", message: "The end date must not be before the start date", path: ["end_date"] });
  } else if (dayCount(value.start_date, value.end_date) + 1 > MAX_ARI_EDIT_DAYS) {
    ctx.addIssue({ code: "custom", message: `Change at most ${MAX_ARI_EDIT_DAYS} days at a time`, path: ["end_date"] });
  }
  if (value.rate === undefined && value.min_stay_arrival === undefined && value.stop_sell === undefined) {
    ctx.addIssue({ code: "custom", message: "Send a rate, a minimum stay or stop sell", path: ["rate"] });
  }
});

const queryBoolean = z.union([z.boolean(), z.enum(["true", "false", "1", "0"])]).transform((value) => value === true || value === "true" || value === "1");
const queryId = z.union([z.number(), z.string().regex(/^\d+$/)]).transform(Number).pipe(idSchema);

export const bookingsQuerySchema = z.object({
  propertyId: queryId.optional(),
  status: z.enum(BOOKING_STATUS_FILTERS).optional(),
  window: z.enum(BOOKING_WINDOWS).default("all"),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  q: z.string().trim().max(120).optional(),
  conflictOnly: queryBoolean.default(false),
}).refine((value) => !value.from || !value.to || value.from <= value.to, {
  message: "The from date must not be after the to date",
  path: ["to"],
});

export const calendarQuerySchema = z.object({
  propertyId: queryId,
  from: isoDateSchema,
  to: isoDateSchema,
}).superRefine((value, ctx) => {
  if (value.to < value.from) {
    ctx.addIssue({ code: "custom", message: "The to date must not be before the from date", path: ["to"] });
  } else if (dayCount(value.from, value.to) + 1 > MAX_CALENDAR_DAYS) {
    ctx.addIssue({ code: "custom", message: `Show at most ${MAX_CALENDAR_DAYS} days at a time`, path: ["to"] });
  }
});

export const accountInputSchema = z.object({
  username: nonEmptyText,
  // Validate without transforming so the password stays exactly as entered.
  password: z.string().refine((value) => value.trim().length > 0, { message: "Enter a password" }),
});

export type PropertySettingsInput = z.infer<typeof propertySettingsInputSchema>;
export type ConnectInput = z.infer<typeof connectInputSchema>;
export type WebhookInput = z.infer<typeof webhookInputSchema>;
export type BlockInput = z.infer<typeof blockInputSchema>;
export type BlockUpdateInput = z.infer<typeof blockUpdateInputSchema>;
export type AriInput = z.infer<typeof ariInputSchema>;
export type BookingsQuery = z.infer<typeof bookingsQuerySchema>;
export type CalendarQuery = z.infer<typeof calendarQuerySchema>;
export type AccountInput = z.infer<typeof accountInputSchema>;

/** Parses with a schema and throws the contract's 400 with `fields`. */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidInputError(result.error.issues);
  return result.data;
}

export type EventDetail = Record<string, unknown>;
