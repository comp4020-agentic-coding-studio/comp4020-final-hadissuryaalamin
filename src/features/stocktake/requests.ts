// Pending-request rebuilding (task T15, design §6). Called inside the
// submission transaction: it replaces only the pending quantities a count
// recalculates, carries every other line unchanged, and allocates PO numbers.

import type { PoolClient } from "pg";
import { StocktakeError } from "./errors.ts";
import { isOrderDay, nextOrderDay } from "./schedule.ts";
import type { SubmitResult } from "./types.ts";

type Queryable = {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

type CountRow = { id: number; count_date: string };

type CountLineRow = {
  item_id: number;
  name: string;
  count_unit: string;
  price: number | null;
  follow_up_since: string | null;
  item_supplier_id: number | null;
  supplier_name: string | null;
  order_days: number[] | null;
  shelf: number | null;
  storage: number | null;
  incoming: number | null;
  par: number | null;
  high_to_pct: number | null;
  cover_pct: number | null;
  effective_par: number | null;
  shortage: number | null;
};

type PendingRequestRow = {
  id: number;
  supplier_id: number | null;
  po_number: string | null;
  supplier_name: string | null;
};

type PendingLineRow = {
  request_id: number;
  item_id: number;
  requested: number;
  name: string;
  count_unit: string;
  price: number | null;
  source_count_id: number;
  shelf: number;
  storage: number;
  incoming: number;
  par: number;
  high_to_pct: number;
  cover_pct: number;
  effective_par: number;
};

type NewLine = {
  item_id: number;
  requested: number;
  name: string;
  count_unit: string;
  price: number | null;
  source_count_id: number;
  shelf: number;
  storage: number;
  incoming: number;
  par: number;
  high_to_pct: number;
  cover_pct: number;
  effective_par: number;
};

export type BuildRequestsResult = Pick<SubmitResult, "requests" | "waiting">;

async function rows<T extends Record<string, unknown>>(
  source: Queryable,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  return (await source.query(text, values)).rows as T[];
}

function supplierKey(supplierId: number | null): string {
  return supplierId === null ? "none" : String(supplierId);
}

async function allocatePoNumber(client: Queryable): Promise<string> {
  const row = (await rows<{ po_number: string }>(
    client,
    "SELECT $$PO-$$ || lpad(nextval($$staycrew.stocktake_po_number_seq$$)::text, 4, $$0$$) AS po_number",
  ))[0];
  return row.po_number;
}

async function insertLine(client: Queryable, requestId: number, line: NewLine): Promise<void> {
  await client.query(
    "INSERT INTO staycrew.stocktake_request_lines" +
      " (request_id, item_id, requested, name, count_unit, price, source_count_id," +
      " shelf, storage, incoming, par, high_to_pct, cover_pct, effective_par)" +
      " VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)",
    [
      requestId, line.item_id, line.requested, line.name, line.count_unit, line.price,
      line.source_count_id, line.shelf, line.storage, line.incoming, line.par,
      line.high_to_pct, line.cover_pct, line.effective_par,
    ],
  );
}

export async function buildRequestsForCount(
  client: PoolClient,
  countId: number,
): Promise<BuildRequestsResult> {
  const count = (await rows<CountRow>(
    client,
    "SELECT id, count_date::text AS count_date FROM staycrew.stocktake_counts WHERE id = $1",
    [countId],
  ))[0];
  if (!count) throw new StocktakeError("not_found");

  const countLines = await rows<CountLineRow>(
    client,
    `SELECT cl.item_id,
            i.name,
            i.count_unit,
            i.purchase_price AS price,
            i.follow_up_since::text AS follow_up_since,
            i.supplier_id AS item_supplier_id,
            supplier.name AS supplier_name,
            CASE WHEN supplier.id IS NOT NULL AND supplier.active
                 THEN supplier.order_days::int[] ELSE NULL END AS order_days,
            cl.shelf, cl.storage, cl.incoming, cl.par, cl.high_to_pct,
            cl.cover_pct, cl.effective_par, cl.shortage
     FROM staycrew.stocktake_count_lines cl
     JOIN staycrew.stocktake_items i ON i.id = cl.item_id
     LEFT JOIN staycrew.stocktake_suppliers supplier ON supplier.id = i.supplier_id
     WHERE cl.count_id = $1
     ORDER BY cl.item_id`,
    [countId],
  );

  const pendingRequests = await rows<PendingRequestRow>(
    client,
    `SELECT r.id, r.supplier_id, r.po_number, supplier.name AS supplier_name
     FROM staycrew.stocktake_requests r
     LEFT JOIN staycrew.stocktake_suppliers supplier ON supplier.id = r.supplier_id
     WHERE r.status = 'pending'
     ORDER BY r.id`,
  );
  const pendingLines = await rows<PendingLineRow>(
    client,
    `SELECT rl.request_id, rl.item_id, rl.requested, rl.name, rl.count_unit,
            rl.price, rl.source_count_id, rl.shelf, rl.storage, rl.incoming,
            rl.par, rl.high_to_pct, rl.cover_pct, rl.effective_par
     FROM staycrew.stocktake_request_lines rl
     JOIN staycrew.stocktake_requests r ON r.id = rl.request_id
     WHERE r.status = 'pending'
     ORDER BY rl.request_id, rl.item_id`,
  );

  const pendingBySupplier = new Map<string, PendingRequestRow>();
  for (const request of pendingRequests) {
    pendingBySupplier.set(supplierKey(request.supplier_id), request);
  }
  const linesByRequest = new Map<number, PendingLineRow[]>();
  for (const line of pendingLines) {
    const list = linesByRequest.get(line.request_id) ?? [];
    list.push(line);
    linesByRequest.set(line.request_id, list);
  }

  const orderedToday = new Set<number>();
  const newLinesBySupplier = new Map<string, NewLine[]>();
  const supplierNames = new Map<string, string | null>();
  const waiting: SubmitResult["waiting"] = [];

  for (const line of countLines) {
    const supplierId = line.order_days === null ? null : line.item_supplier_id;
    const supplierName = line.order_days === null ? null : line.supplier_name;
    const key = supplierKey(supplierId);
    supplierNames.set(key, supplierName);
    const laterFollowUp = line.follow_up_since !== null && line.follow_up_since > count.count_date;
    const ordered = isOrderDay(line.order_days, count.count_date) && !laterFollowUp;
    const shortage = line.shortage === null ? 0 : Number(line.shortage);

    if (ordered) {
      orderedToday.add(line.item_id);
      if (shortage > 0 && line.par !== null && line.effective_par !== null) {
        const list = newLinesBySupplier.get(key) ?? [];
        list.push({
          item_id: line.item_id,
          requested: shortage,
          name: line.name,
          count_unit: line.count_unit,
          price: line.price,
          source_count_id: countId,
          shelf: Number(line.shelf ?? 0),
          storage: Number(line.storage ?? 0),
          incoming: Number(line.incoming ?? 0),
          par: Number(line.par),
          high_to_pct: Number(line.high_to_pct ?? 0),
          cover_pct: Number(line.cover_pct ?? 0),
          effective_par: Number(line.effective_par),
        });
        newLinesBySupplier.set(key, list);
      }
    } else if (shortage > 0) {
      waiting.push({
        item_id: line.item_id,
        name: line.name,
        count_unit: line.count_unit,
        shortage,
        supplier_name: supplierName,
        next_order_day: nextOrderDay(line.order_days, count.count_date),
      });
    }
  }

  const keys = new Set<string>([...pendingBySupplier.keys(), ...newLinesBySupplier.keys()]);
  const orderedKeys = [...keys].sort((a, b) => {
    if (a === "none") return 1;
    if (b === "none") return -1;
    return Number(a) - Number(b);
  });

  const requests: SubmitResult["requests"] = [];

  for (const key of orderedKeys) {
    const pending = pendingBySupplier.get(key);
    const pendingLinesForRequest = pending ? linesByRequest.get(pending.id) ?? [] : [];
    const carried = pendingLinesForRequest.filter((line) => !orderedToday.has(line.item_id));
    const removed = pendingLinesForRequest.filter((line) => orderedToday.has(line.item_id));
    const newLines = newLinesBySupplier.get(key) ?? [];
    if (newLines.length === 0 && removed.length === 0) continue;

    const supplierId = pending ? pending.supplier_id : key === "none" ? null : Number(key);
    const supplierName = pending ? pending.supplier_name : supplierNames.get(key) ?? null;

    const allLines: NewLine[] = [
      ...newLines,
      ...carried.map((line) => ({
        item_id: line.item_id,
        requested: Number(line.requested),
        name: line.name,
        count_unit: line.count_unit,
        price: line.price,
        source_count_id: Number(line.source_count_id),
        shelf: Number(line.shelf),
        storage: Number(line.storage),
        incoming: Number(line.incoming),
        par: Number(line.par),
        high_to_pct: Number(line.high_to_pct),
        cover_pct: Number(line.cover_pct),
        effective_par: Number(line.effective_par),
      })),
    ];

    if (allLines.length === 0) {
      if (pending) {
        await client.query(
          "UPDATE staycrew.stocktake_requests SET status = 'replaced', replaced_by = NULL WHERE id = $1",
          [pending.id],
        );
      }
      continue;
    }

    if (pending) {
      await client.query(
        "UPDATE staycrew.stocktake_requests SET status = 'replaced' WHERE id = $1",
        [pending.id],
      );
    }

    const poNumber = supplierId === null ? null : await allocatePoNumber(client);
    const created = (await rows<{ id: number }>(
      client,
      `INSERT INTO staycrew.stocktake_requests (po_number, supplier_id, status, count_id)
       VALUES ($1, $2, 'pending', $3)
       RETURNING id`,
      [poNumber, supplierId, countId],
    ))[0];

    for (const line of allLines) await insertLine(client, created.id, line);

    if (pending) {
      await client.query(
        "UPDATE staycrew.stocktake_requests SET replaced_by = $2 WHERE id = $1",
        [pending.id, created.id],
      );
    }

    requests.push({
      request_id: created.id,
      po_number: poNumber,
      supplier_id: supplierId,
      supplier_name: supplierName,
      lines: allLines.map((line) => ({
        item_id: line.item_id,
        name: line.name,
        count_unit: line.count_unit,
        requested: line.requested,
      })),
    });
  }

  return { requests, waiting };
}
