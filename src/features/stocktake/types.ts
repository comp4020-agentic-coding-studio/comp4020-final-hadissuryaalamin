// Shared Stocktake contracts (task T06). The JSON shapes are copied from
// docs/features/stocktake/contracts.md §8. Every later operation imports these
// names instead of re-declaring a field, and every route validates with these
// schemas before it calls an operation. No product rule is added here.

import * as z from "zod";
import type { ApplicationDatabase } from "../../db/postgres.ts";
import type { Role } from "../../db/types.ts";
import { StocktakeAccessError } from "./errors.ts";

/** PAR is at most 99,999 (design §5). */
export const PAR_MAX = 99_999;
/** A quantity a person enters is at most 999,999 (design §5). */
export const ENTERED_QUANTITY_MAX = 999_999;
/** Calculated and accumulated quantities may reach 2,000,000,000 (design §5). */
export const STORED_QUANTITY_MAX = 2_000_000_000;
/** `purchase_price` is PostgreSQL numeric(12,2): at most ten whole digits and
 * two decimal places. Anything above this cannot be stored. */
export const PURCHASE_PRICE_MAX = 9_999_999_999.99;

export const COUNT_AREAS = [
  "right_shelf", "middle_shelf", "left_shelf", "back_shelf_1", "back_shelf_2",
  "storage_right", "storage_left", "storage_back", "unpacked",
] as const;

export const STOCKTAKE_ROLES = ["admin", "storekeeper", "purchasing"] as const;

export type Area = (typeof COUNT_AREAS)[number];
export type Frequency = "daily" | "twice_weekly" | "weekly" | "monthly";
export type StocktakeRole = (typeof STOCKTAKE_ROLES)[number];
export type StocktakeVia = "web" | "slack";
export type StocktakeActor =
  | { userId: number; role: Role; via: StocktakeVia }
  | { userId: null; role: "system"; via: "system" };

export const areaSchema = z.enum(COUNT_AREAS);
export const frequencySchema = z.enum(["daily", "twice_weekly", "weekly", "monthly"]);
export const idSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const parSchema = z.number().int().min(0).max(PAR_MAX);
export const enteredQuantitySchema = z.number().int().min(0).max(ENTERED_QUANTITY_MAX);
export const nullableEnteredQuantitySchema = enteredQuantitySchema.nullable();
export const highToPctSchema = z.number().int().min(0).max(100);
export const orderDaysSchema = z.array(z.number().int().min(1).max(7)).min(1).refine(
  (days) => new Set(days).size === days.length,
  { message: "Order days must not repeat" },
);

const nonEmptyText = z.string().trim().min(1);
/** Nonblank text kept exactly as entered. Passwords are hashed from the
 * submitted string, so trimming here would store a different password than
 * `POST /login` later compares. */
const nonBlankText = z.string().refine((value) => value.trim().length > 0, {
  message: "This field is required.",
});
const nullableText = z.string().nullable();

export const lineSaveInputSchema = z.object({
  shelf: nullableEnteredQuantitySchema,
  storage: nullableEnteredQuantitySchema,
  revision: idSchema,
});

export const lineConfirmInputSchema = z.object({ revision: idSchema });

export const addLineInputSchema = z.object({ item_id: idSchema });

export const receiveInputSchema = z.object({
  lines: z.array(z.object({ line_id: idSchema, received: enteredQuantitySchema })).min(1),
});

export const approveInputSchema = z.object({
  drops: z.array(z.object({ line_id: idSchema, reason: nonEmptyText })).default([]),
});

export const rejectInputSchema = z.object({ reason: nonEmptyText });

export const adjustInputSchema = z.object({
  quantity: enteredQuantitySchema,
  reason: nonEmptyText,
  evidence_image_id: idSchema.nullable().optional(),
});

export const highToInputSchema = z.object({ on: z.boolean() });

export const itemInputSchema = z.object({
  name: nonEmptyText,
  category_id: idSchema,
  count_unit: nonEmptyText,
  par: parSchema.nullable().default(null),
  supplier_id: idSchema.nullable().default(null),
  // The database column is numeric(12,2); a larger value must fail validation
  // as a structured 400 instead of reaching PostgreSQL as SQLSTATE 22003.
  purchase_price: z.number().finite().min(0).max(PURCHASE_PRICE_MAX).nullable().default(null),
  supplier_reference: nullableText.default(null),
  notes: nullableText.default(null),
  count_frequency: frequencySchema,
  high_to_pct: highToPctSchema.default(15),
  active: z.boolean().default(true),
});

export const supplierInputSchema = z.object({
  name: nonEmptyText,
  email: nullableText.default(null),
  phone: nullableText.default(null),
  website_url: nullableText.default(null),
  order_days: orderDaysSchema,
  cover_day: z.number().int().min(1).max(7).nullable().default(null),
  cover_pct: z.number().int().min(0).max(100).default(0),
  active: z.boolean().default(true),
});

export const categoryInputSchema = z.object({ name: nonEmptyText });

export const accountInputSchema = z.object({
  username: nonEmptyText,
  // Validate without transforming: the password must stay exactly as entered,
  // including surrounding spaces, to match `hashPassword` and `POST /login`.
  password: nonBlankText,
  role: z.enum(["storekeeper", "purchasing"]),
});

export type ItemInput = z.infer<typeof itemInputSchema>;
export type SupplierInput = z.infer<typeof supplierInputSchema>;
export type CategoryInput = z.infer<typeof categoryInputSchema>;
export type AccountInput = z.infer<typeof accountInputSchema>;
export type LineSaveInput = z.infer<typeof lineSaveInputSchema>;
export type LineConfirmInput = z.infer<typeof lineConfirmInputSchema>;
export type AddLineInput = z.infer<typeof addLineInputSchema>;
export type ReceiveInput = z.infer<typeof receiveInputSchema>;
export type ApproveInput = z.infer<typeof approveInputSchema>;
export type RejectInput = z.infer<typeof rejectInputSchema>;
export type AdjustInput = z.infer<typeof adjustInputSchema>;
export type HighToInput = z.infer<typeof highToInputSchema>;

/** The image-storage seam. Hosted and in-memory implementations arrive in T12;
 * T06 only injects the interface and refuses work when it is missing. */
export interface StocktakeImageStorage {
  put(objectKey: string, bytes: Buffer, contentType: "image/jpeg"): Promise<void>;
  get(objectKey: string): Promise<{ bytes: Buffer; contentType: string } | null>;
  delete(objectKey: string): Promise<void>;
}

/** Options every Stocktake route plugin receives from buildApp. */
export type StocktakeRouteOptions = {
  db: ApplicationDatabase;
  imageStorage?: StocktakeImageStorage;
};

/** The route table each module owns; later tasks add the handlers. */
export type StocktakeRouteDefinition = {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  roles: readonly StocktakeRole[];
};

/** Throws StocktakeAccessError unless this trusted actor may run the operation.
 * Direct callers (Slack, Expenses, tests) therefore enforce the same roles. */
export function authorizeActor(actor: StocktakeActor, roles: readonly StocktakeRole[]): void {
  if (actor.via === "system" || actor.userId === null) {
    throw new StocktakeAccessError(roles);
  }
  if (!roles.includes(actor.role as StocktakeRole)) throw new StocktakeAccessError(roles);
}

// ---------------------------------------------------------------------------
// Response shapes (contracts.md §8). These are exact; changing one needs every
// task that uses it to agree.
// ---------------------------------------------------------------------------

export type Person = { user_id: number; username: string };
export type HighTo = { on: boolean; since: string | null };

export type Category = { id: number; name: string };
export type Supplier = {
  id: number; code: string; name: string; email: string | null; phone: string | null;
  website_url: string | null; order_days: number[]; cover_day: number | null;
  cover_pct: number; active: boolean;
};
export type Item = {
  id: number; name: string; category_id: number; count_unit: string; par: number | null;
  supplier_id: number | null; purchase_price: number | null; supplier_reference: string | null;
  notes: string | null; count_frequency: Frequency; high_to_pct: number; active: boolean;
  image_id: number | null;
};
export type CatalogueResponse = {
  items: Item[]; suppliers: Supplier[]; categories: Category[]; high_to: HighTo;
  missing: { par: number; supplier: number; price: number };
};
export type ItemPhotoResponse = { image_id: number | null };
export type AccountsResponse = {
  accounts: { user_id: number; username: string; role: "storekeeper" | "purchasing" }[];
};

export type ItemSummary = {
  item_id: number; name: string; category: string; count_unit: string; image_id: number | null;
};
export type CountLine = ItemSummary & {
  supplier_name: string | null;
  due_reason: "scheduled" | "follow_up" | "added";
  shelf: number | null; storage: number | null;
  confirmed: boolean; from_last_count: boolean; revision: number;
  counted_by: Person | null; counted_at: string | null;
  on_hand: number | null;
  incoming: number; par: number | null;
  high_to_pct: number; cover_pct: number;
  effective_par: number | null; preview_order: number | null;
  result: "ok" | "order" | "no_supplier";
  no_par: boolean;
};
export type Photo = { image_id: number | null; area: Area; taken_at: string; expired: boolean };
export type Count = {
  id: number; count_date: string; kind: "regular" | "correction";
  status: "open" | "submitted" | "discarded";
  started_by: Person; started_at: string;
  submitted_by: Person | null; submitted_at: string | null;
  high_to_on: boolean; lines: CountLine[]; photos: Photo[];
};
export type TodayResponse = {
  date: string; is_order_day: boolean; next_order_day: string;
  due_count: number;
  next_kind: "regular" | "correction";
  open_count: Count | null; high_to: HighTo;
  undelivered: { request_id: number; po_number: string; supplier_name: string }[];
  addable_items: ItemSummary[];
};
export type CountsResponse = {
  counts: {
    id: number; count_date: string; kind: "regular" | "correction";
    submitted_by: Person; submitted_at: string; line_count: number; photo_count: number;
  }[];
  next_before: number | null;
};
export type LineResponse = { line: CountLine };
export type SubmitResult = {
  count_id: number; count_date: string; submitted_at: string;
  requests: {
    request_id: number; po_number: string | null; supplier_id: number | null;
    supplier_name: string | null; lines: { item_id: number; name: string; count_unit: string; requested: number }[];
  }[];
  waiting: {
    item_id: number; name: string; count_unit: string; shortage: number;
    supplier_name: string | null; next_order_day: string;
  }[];
};

export type RequestStatus = "pending" | "replaced" | "rejected" | "incoming" | "received" | "closed";
export type RequestLine = {
  id: number; item_id: number; name: string; count_unit: string; image_id: number | null;
  price: number | null; requested: number; confirmed: number | null;
  received: number | null; received_by: Person | null; received_at: string | null;
  expected: number; short: number; finished: boolean; drop_reason: string | null;
  source_count_id: number; shelf: number; storage: number; incoming: number;
  par: number; high_to_pct: number; cover_pct: number; effective_par: number;
  adjustments: { at: string; by: Person; from: number; to: number; reason: string; image_id: number | null }[];
};
export type RequestSummary = {
  id: number; po_number: string | null; supplier_id: number | null; supplier_name: string | null;
  status: RequestStatus; partly_received: boolean; line_count: number;
  created_at: string; decided_at: string | null; reject_reason: string | null;
};
export type RequestDetail = RequestSummary & {
  count_id: number; count_date: string; decided_by: Person | null;
  replaced_by: number | null; latest_request_id: number | null; read_only: boolean;
  lines: RequestLine[];
  timeline: { at: string; action: string; by: Person | null; text: string }[];
};
export type RequestsResponse = {
  requests: RequestSummary[]; counts: { pending: number; incoming: number };
  next_before: number | null;
};
export type EvidenceResponse = { image_id: number };

export type StocktakeEventDetail = {
  old?: unknown;
  new?: unknown;
  reason?: string;
} & Record<string, unknown>;

export type InvalidInputField = { field: string; message: string };
