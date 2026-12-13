// Request and history read models (task T20). These are read-only: they
// authorize the actor, then return the exact contracts.md section 8 shapes. The
// request detail itself lives in requests.ts because the decision operations
// return the same shape after a write.

import * as z from "zod";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { expiredCountPhotoCondition } from "./images.ts";
import { readRequestDetail } from "./requests.ts";
import {
  authorizeActor,
  STOCKTAKE_ROLES,
  type CountsResponse,
  type RequestDetail,
  type RequestsResponse,
  type RequestStatus,
  type RequestSummary,
  type StocktakeActor,
} from "./types.ts";

type Queryable = {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

export const requestListQuerySchema = z.object({
  status: z.enum(["pending", "incoming", "history"]).optional(),
  q: z.string().trim().min(1).optional(),
  before: z.coerce.number().int().min(1).optional(),
});

export const countListQuerySchema = z.object({
  before: z.coerce.number().int().min(1).optional(),
});

export type RequestListQuery = z.infer<typeof requestListQuerySchema>;
export type CountListQuery = z.infer<typeof countListQuerySchema>;

const PAGE_SIZE = 30;

type RequestSummaryRow = {
  id: number;
  po_number: string | null;
  supplier_id: number | null;
  supplier_name: string | null;
  status: RequestStatus;
  created_at: string;
  decided_at: string | null;
  reject_reason: string | null;
  line_count: number;
  received_count: number;
};

type CountHistoryRow = {
  id: number;
  count_date: string;
  kind: "regular" | "correction";
  submitted_by: number;
  submitted_username: string;
  submitted_at: string;
  line_count: number;
  photo_count: number;
};

async function rows<T extends Record<string, unknown>>(
  source: Queryable,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  return (await source.query(text, values)).rows as T[];
}

function toRequestSummary(row: RequestSummaryRow): RequestSummary {
  return {
    id: row.id,
    po_number: row.po_number,
    supplier_id: row.supplier_id,
    supplier_name: row.supplier_name,
    status: row.status,
    partly_received: row.received_count > 0 && row.received_count < row.line_count,
    line_count: row.line_count,
    created_at: row.created_at,
    decided_at: row.decided_at,
    reject_reason: row.reject_reason,
  };
}

/** Pending and incoming are returned in full; history pages 30 at a time
 * (contracts.md section 9). `counts` always reports the whole pending/incoming totals
 * so the tabs keep their badges while a filter is applied. */
export async function listRequests(
  source: PostgresDatabase,
  query: RequestListQuery,
  actor: StocktakeActor,
): Promise<RequestsResponse> {
  authorizeActor(actor, STOCKTAKE_ROLES);
  const statuses = query.status === "history"
    ? ["received", "closed", "rejected", "replaced"]
    : query.status === undefined ? null : [query.status];
  const values: unknown[] = [];
  const where: string[] = [];
  if (statuses !== null) {
    values.push(statuses);
    where.push(`r.status = ANY($${values.length}::text[])`);
  }
  if (query.q !== undefined) {
    values.push(`%${query.q}%`);
    where.push(`(r.po_number ILIKE $${values.length} OR supplier.name ILIKE $${values.length})`);
  }
  if (query.before !== undefined) {
    values.push(query.before);
    where.push(`r.id < $${values.length}`);
  }
  const paged = query.status === "history";
  const result = await rows<RequestSummaryRow>(
    source,
    `SELECT r.id, r.po_number, r.supplier_id, supplier.name AS supplier_name,
            r.status, r.created_at, r.decided_at, r.reject_reason,
            count(rl.id)::int AS line_count,
            count(rl.received)::int AS received_count
     FROM staycrew.stocktake_requests r
     LEFT JOIN staycrew.stocktake_suppliers supplier ON supplier.id = r.supplier_id
     LEFT JOIN staycrew.stocktake_request_lines rl ON rl.request_id = r.id
     ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
     GROUP BY r.id, supplier.name
     ORDER BY r.id DESC
     ${paged ? `LIMIT ${PAGE_SIZE + 1}` : ""}`,
    values,
  );
  const totals = (await rows<{ pending: number; incoming: number }>(
    source,
    `SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending,
            count(*) FILTER (WHERE status = 'incoming')::int AS incoming
     FROM staycrew.stocktake_requests`,
  ))[0];
  const page = paged && result.length > PAGE_SIZE ? result.slice(0, PAGE_SIZE) : result;
  return {
    requests: page.map(toRequestSummary),
    counts: { pending: totals.pending, incoming: totals.incoming },
    next_before: paged && result.length > PAGE_SIZE ? page[page.length - 1].id : null,
  };
}

export async function getRequestDetail(
  source: PostgresDatabase,
  requestId: number,
  actor: StocktakeActor,
): Promise<RequestDetail> {
  authorizeActor(actor, STOCKTAKE_ROLES);
  return readRequestDetail(source, requestId);
}

/** Submitted counts, newest first, 30 at a time (contracts.md section 9). */
export async function listCounts(
  source: PostgresDatabase,
  query: CountListQuery,
  actor: StocktakeActor,
): Promise<CountsResponse> {
  authorizeActor(actor, STOCKTAKE_ROLES);
  const values: unknown[] = [];
  let before = "";
  if (query.before !== undefined) {
    values.push(query.before);
    before = `AND c.id < $${values.length}`;
  }
  const result = await rows<CountHistoryRow>(
    source,
    `SELECT c.id, c.count_date::text AS count_date, c.kind,
            c.submitted_by, u.username AS submitted_username, c.submitted_at,
            count(cl.item_id)::int AS line_count,
            (SELECT count(*)::int FROM staycrew.stocktake_images img
             WHERE img.kind = 'count_area' AND img.count_id = c.id
               AND img.attached_at IS NOT NULL
               AND (img.deleted_at IS NULL OR ${expiredCountPhotoCondition("img")})) AS photo_count
     FROM staycrew.stocktake_counts c
     JOIN staycrew.users u ON u.id = c.submitted_by
     LEFT JOIN staycrew.stocktake_count_lines cl ON cl.count_id = c.id
     WHERE c.status = 'submitted' ${before}
     GROUP BY c.id, u.username
     ORDER BY c.id DESC
     LIMIT ${PAGE_SIZE + 1}`,
    values,
  );
  const page = result.length > PAGE_SIZE ? result.slice(0, PAGE_SIZE) : result;
  return {
    counts: page.map((row) => ({
      id: row.id,
      count_date: row.count_date,
      kind: row.kind,
      submitted_by: { user_id: row.submitted_by, username: row.submitted_username },
      submitted_at: row.submitted_at,
      line_count: row.line_count,
      photo_count: row.photo_count,
    })),
    next_before: result.length > PAGE_SIZE ? page[page.length - 1].id : null,
  };
}
